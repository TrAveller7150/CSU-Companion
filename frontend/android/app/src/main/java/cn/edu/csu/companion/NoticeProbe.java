package cn.edu.csu.companion;

import android.app.Notification;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.os.Parcelable;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class NoticeProbe {
    private static final Pattern UNREAD = Pattern.compile(
        "^\\[\\d+条(?:新消息)?\\]\\s*|\\s*[(（]\\d+条(?:新消息|消息)?[)）]$");
    private static final Pattern PLACEHOLDER = Pattern.compile(
        "(?:你|您)?(?:收到(?:了)?)?(?:一|\\d+)?条?(?:新)?消息[。！!]?|\\[?(?:图片|语音|视频|文件)\\]?|\\d+个联系人发来\\d+条新消息");

    static synchronized boolean arm(SharedPreferences prefs, boolean allowed, String wx, String qq, boolean dismiss) {
        if (!allowed) return false;
        NoticeChannels.reset();
        start(prefs, wx, qq);
        prefs.edit().putBoolean("dismiss", dismiss).apply();
        return true;
    }

    static synchronized void start(SharedPreferences prefs, String wx, String qq) {
        prefs.edit().clear().putString("wx", wx).putString("qq", qq)
            .putLong("since", System.currentTimeMillis()).putBoolean("running", true).apply();
    }

    static synchronized void stop(SharedPreferences prefs) {
        prefs.edit().putBoolean("running", false).apply();
    }

    static synchronized void clear(SharedPreferences prefs) {
        prefs.edit().remove("wxStats").remove("qqStats").remove("parseError")
            .putLong("since", System.currentTimeMillis()).apply();
    }

    static synchronized void reset(SharedPreferences prefs) {
        prefs.edit().clear().apply();
    }

    static synchronized JSONObject report(SharedPreferences prefs, String key) throws JSONException {
        String raw = prefs.getString(key + "Stats", null);
        if (raw != null) return new JSONObject(raw);
        return new JSONObject().put("posts", 0).put("matched", 0).put("summary", 0)
            .put("hidden", 0).put("readable", 0).put("last", 0).put("samples", new JSONArray());
    }

    private static void count(JSONObject stats, String key) throws JSONException {
        stats.put(key, stats.getInt(key) + 1);
    }

    private static String value(Bundle extras, String key) {
        CharSequence text = extras.getCharSequence(key);
        return text == null ? "" : text.toString().trim();
    }

    // Keep only a bounded preview. A notification update can repeat previous messages.
    private static void sample(JSONObject stats, String group, String text, long time, boolean stamped, boolean verified) throws JSONException {
        if (text.isEmpty() || PLACEHOLDER.matcher(UNREAD.matcher(text).replaceAll("")).matches()) {
            count(stats, "hidden");
            return;
        }
        String preview = text.length() > 240 ? text.substring(0, 240) + "…" : text;
        JSONArray samples = stats.getJSONArray("samples");
        for (int i = samples.length() - 1; i >= 0; i--) {
            JSONObject previous = samples.getJSONObject(i);
            if (group.equals(previous.optString("group")) && preview.equals(previous.getString("text"))
                && Math.abs(time - previous.getLong("time")) <= (stamped ? 0 : 10000)) return;
        }
        if (samples.length() >= 20) samples.remove(0);
        samples.put(new JSONObject().put("group", group).put("time", time).put("text", preview).put("verified", verified));
        count(stats, "readable");
    }

    static boolean groupEvidence(Notification n, String target) {
        return (n.flags & Notification.FLAG_GROUP_SUMMARY) == 0 && n.extras != null
            && n.extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION)
            && !target.isEmpty() && target.equals(value(n.extras, Notification.EXTRA_CONVERSATION_TITLE));
    }

    static synchronized String record(SharedPreferences prefs, String pkg, Notification n, long now)
            throws JSONException {
        String key;
        if ("com.tencent.mm".equals(pkg)) key = "wx";
        else if ("com.tencent.mobileqq".equals(pkg)) key = "qq";
        else return null;
        if (!prefs.getBoolean("running", false)) return null;
        String target = prefs.getString(key, "");
        if (target.isEmpty()) return null;
        String match = null;

        JSONObject stats = report(prefs, key);
        count(stats, "posts");
        stats.put("last", now);
        if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) {
            count(stats, "summary");
        } else if (n.extras != null) {
            Bundle extras = n.extras;
            String title = value(extras, Notification.EXTRA_CONVERSATION_TITLE);
            if (title.isEmpty()) title = value(extras, Notification.EXTRA_TITLE);
            for (String group : target.split("\\n")) {
                if (group.equals(title) || group.equals(UNREAD.matcher(title).replaceAll("").trim())) {
                    match = group;
                    break;
                }
            }
            if (match != null) {
                count(stats, "matched");
                Parcelable[] messages = extras.getParcelableArray(Notification.EXTRA_MESSAGES);
                if (messages != null && messages.length > 0) {
                    for (int i = Math.max(0, messages.length - 20); i < messages.length; i++) {
                        if (!(messages[i] instanceof Bundle)) continue;
                        Bundle message = (Bundle) messages[i];
                        long timestamp = message.getLong("time");
                        if (timestamp > 0 && timestamp < prefs.getLong("since", 0)) continue;
                        sample(stats, match, value(message, "text"), timestamp > 0 ? timestamp : now, timestamp > 0, groupEvidence(n, match));
                    }
                } else {
                    String text = value(extras, Notification.EXTRA_BIG_TEXT);
                    if (text.isEmpty()) text = value(extras, Notification.EXTRA_TEXT);
                    sample(stats, match, text, now, false, groupEvidence(n, match));
                }
            }
        }
        prefs.edit().putString(key + "Stats", stats.toString()).apply();
        return match;
    }
}
