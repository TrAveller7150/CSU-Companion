package cn.edu.csu.companion;

import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Intent;
import android.os.Build;
import android.service.notification.NotificationListenerService;
import android.content.SharedPreferences;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONException;

@CapacitorPlugin(name = "GroupNotices")
public class NoticePlugin extends Plugin {
    private ComponentName listener() {
        return new ComponentName(getContext(), NoticeListener.class);
    }

    private boolean allowed() {
        if (Build.VERSION.SDK_INT >= 27) {
            return getContext().getSystemService(NotificationManager.class).isNotificationListenerAccessGranted(listener());
        }
        return NotificationManagerCompat.getEnabledListenerPackages(getContext()).contains(getContext().getPackageName());
    }

    @PluginMethod public void status(PluginCall call) {
        SharedPreferences prefs = NoticeListener.prefs(getContext());
        JSObject result = new JSObject();
        result.put("allowed", allowed());
        result.put("connected", NoticeListener.connected);
        result.put("dismiss", prefs.getBoolean("dismiss", false));
        result.put("running", prefs.getBoolean("running", false));
        result.put("since", prefs.getLong("since", 0));
        result.put("parseError", prefs.getBoolean("parseError", false));
        try {
            for (String key : new String[]{"wx", "qq"}) {
                result.put(key, NoticeProbe.report(prefs, key).put("group", prefs.getString(key, ""))
                    .put("channels", NoticeChannels.forApp(key).details()));
            }
            call.resolve(result);
        } catch (JSONException e) {
            call.reject("记录读取失败，请清空后重新测试");
        }
    }

    @PluginMethod public void settings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            String key = call.getString("key", "");
            if (!key.isEmpty()) {
                if (!key.equals("wx") && !key.equals("qq")) { call.reject("未知平台"); return; }
                String channel = NoticeChannels.forApp(key).settingsChannel(call.getString("group", ""));
                if (channel == null) { call.reject("未确认独立会话渠道"); return; }
                intent = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, key.equals("wx") ? "com.tencent.mm" : "com.tencent.mobileqq")
                    .putExtra(Settings.EXTRA_CHANNEL_ID, channel);
            }
            getActivity().startActivity(intent);
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("请在系统设置中搜索“通知使用权”，选择中南学业助手");
        }
    }

    @PluginMethod public void control(PluginCall call) {
        SharedPreferences prefs = NoticeListener.prefs(getContext());
        synchronized (NoticeProbe.class) {
            switch (call.getString("action", "")) {
                case "start":
                    String wx = call.getString("wx", "").trim();
                    String qq = call.getString("qq", "").trim();
                    if (wx.isEmpty() && qq.isEmpty() || !valid(wx) || !valid(qq)) {
                        call.reject("请填写有效的测试群名");
                        return;
                    }
                    if (!NoticeProbe.arm(prefs, allowed(), wx, qq, call.getBoolean("dismiss", false))) {
                        call.reject("请先授权通知使用权");
                        return;
                    }
                    AnalysisJob.pause(getContext());
                    break;
                case "reconnect":
                    if (!allowed()) { call.reject("请先授权通知使用权"); return; }
                    break;
                case "stop": AnalysisJob.pause(getContext()); NoticeProbe.stop(prefs); break;
                case "clear": NoticeChannels.reset(); NoticeProbe.clear(prefs); break;
                case "reset": AnalysisJob.pause(getContext()); NoticeChannels.reset(); NoticeProbe.reset(prefs); break;
                default: call.reject("不支持的操作"); return;
            }
        }
        if (!NoticeListener.connected && Build.VERSION.SDK_INT >= 24
                && ("start".equals(call.getString("action")) || "reconnect".equals(call.getString("action")))) {
            try {
                NotificationListenerService.requestRebind(listener());
            } catch (RuntimeException e) {
                call.reject("系统未接受重连请求，请关闭后重新授予通知使用权");
                return;
            }
        }
        status(call);
    }

    private static boolean valid(String names) {
        if (names.isEmpty()) return true;
        for (String name : names.split("\\n")) {
            if (name.trim().isEmpty() || name.length() > 100) return false;
        }
        return true;
    }
}
