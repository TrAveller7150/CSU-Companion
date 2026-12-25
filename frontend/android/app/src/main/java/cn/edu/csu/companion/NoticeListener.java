package cn.edu.csu.companion;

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
            NoticeProbe.record(store, sbn.getPackageName(), sbn.getNotification(), sbn.getPostTime());
        } catch (JSONException | RuntimeException e) {
            // Malformed third-party extras must never expose private text in logs.
            store.edit().putBoolean("parseError", true).apply();
        }
    }
}
