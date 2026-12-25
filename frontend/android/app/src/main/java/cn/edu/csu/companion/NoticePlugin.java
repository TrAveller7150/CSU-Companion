package cn.edu.csu.companion;

import android.content.Intent;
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
    @PluginMethod public void status(PluginCall call) {
        SharedPreferences prefs = NoticeListener.prefs(getContext());
        JSObject result = new JSObject();
        boolean allowed = NotificationManagerCompat.getEnabledListenerPackages(getContext())
            .contains(getContext().getPackageName());
        result.put("allowed", allowed);
        result.put("connected", NoticeListener.connected);
        result.put("running", prefs.getBoolean("running", false));
        result.put("since", prefs.getLong("since", 0));
        result.put("parseError", prefs.getBoolean("parseError", false));
        try {
            for (String key : new String[]{"wx", "qq"}) {
                result.put(key, NoticeProbe.report(prefs, key).put("group", prefs.getString(key, "")));
            }
            call.resolve(result);
        } catch (JSONException e) {
            call.reject("记录读取失败，请清空后重新测试");
        }
    }

    @PluginMethod public void settings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("请在系统设置中搜索“通知使用权”，选择中南学业助手");
        }
    }

    @PluginMethod public void control(PluginCall call) {
        SharedPreferences prefs = NoticeListener.prefs(getContext());
        switch (call.getString("action", "")) {
            case "start":
                String wx = call.getString("wx", "").trim();
                String qq = call.getString("qq", "").trim();
                if (wx.isEmpty() && qq.isEmpty() || wx.length() > 100 || qq.length() > 100) {
                    call.reject("请填写有效的测试群名");
                    return;
                }
                if (!NoticeListener.connected) {
                    call.reject("通知监听尚未连接，请检查通知使用权");
                    return;
                }
                NoticeProbe.start(prefs, wx, qq);
                break;
            case "stop": NoticeProbe.stop(prefs); break;
            case "clear": NoticeProbe.clear(prefs); break;
            case "reset": NoticeProbe.reset(prefs); break;
            default: call.reject("不支持的操作"); return;
        }
        status(call);
    }
}
