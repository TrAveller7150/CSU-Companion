package cn.edu.csu.companion;

import android.app.Notification;
import android.app.NotificationChannel;
import android.os.Build;
import android.content.Context;
import android.content.SharedPreferences;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import org.json.JSONException;

public class NoticeListener extends NotificationListenerService {
    static volatile boolean connected;

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("group-notice-probe", MODE_PRIVATE);
    }

    @Override public void onListenerConnected() { connected = true; }
    @Override public void onListenerDisconnected() { connected = false; }
    @Override public void onDestroy() {
        connected = false;
        super.onDestroy();
    }

    @Override public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null || !connected) return;
        SharedPreferences store = prefs(this);
        if (!store.getBoolean("running", false) || sbn.getPostTime() < store.getLong("since", 0)) return;
        try {
            String pkg = sbn.getPackageName();
            String key = "com.tencent.mm".equals(pkg) ? "wx" : "com.tencent.mobileqq".equals(pkg) ? "qq" : null;
            if (key == null || store.getString(key, "").isEmpty()) return;
            Notification n = sbn.getNotification();
            synchronized (NoticeProbe.class) {
                if (!store.getBoolean("running", false) || sbn.getPostTime() < store.getLong("since", 0)) return;
                int before = NoticeProbe.report(store, key).getInt("readable");
                String group = NoticeProbe.record(store, pkg, n, sbn.getPostTime());
                if (group != null) {
                    org.json.JSONObject report = NoticeProbe.report(store, key);
                    int added = report.getInt("readable") - before;
                    if (added > 0) AnalysisJob.collect(this, key, group, report.getJSONArray("samples"), added);
                }
                if (Build.VERSION.SDK_INT < 26 || (n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
                Ranking rank = new Ranking();
                NotificationChannel channel = getCurrentRanking().getRanking(sbn.getKey(), rank) ? rank.getChannel() : null;
                String shortcut = n.getShortcutId();
                boolean separate = Build.VERSION.SDK_INT >= 30 && channel != null && shortcut != null
                    && shortcut.equals(channel.getConversationId());
                NoticeChannels info = NoticeChannels.forApp(key);
                boolean verified = info.observe(group, channel == null ? n.getChannelId() : channel.getId(),
                    shortcut, group != null && NoticeProbe.groupEvidence(n, group), separate);
                if (!verified || !store.getBoolean("dismiss", false) || !sbn.isClearable() || sbn.isOngoing()) return;
                // Some apps reuse notification keys. Recheck the active conversation immediately before dismissal.
                StatusBarNotification[] active = getActiveNotifications(new String[]{sbn.getKey()});
                if (active == null || active.length != 1) return;
                StatusBarNotification current = active[0];
                if (!sbn.getKey().equals(current.getKey()) || current.getPostTime() != sbn.getPostTime()
                    || !current.isClearable() || current.isOngoing()
                    || !shortcut.equals(current.getNotification().getShortcutId())
                    || !NoticeProbe.groupEvidence(current.getNotification(), group)) return;
                cancelNotification(sbn.getKey());
                info.requested(group);
            }
        } catch (JSONException | RuntimeException e) {
            // Malformed third-party extras must never expose private text in logs.
            store.edit().putBoolean("parseError", true).apply();
        }
    }
}
