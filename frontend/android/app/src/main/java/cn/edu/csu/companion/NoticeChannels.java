package cn.edu.csu.companion;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.HashMap;
import java.util.Map;

// Keep channel identifiers in process only. Never persist a private chat's name or shortcut.
final class NoticeChannels {
    private static final Map<String, NoticeChannels> apps = new HashMap<>();
    private final Map<String, String> channels = new HashMap<>();
    private final Map<String, String> shortcutOwners = new HashMap<>();
    private final Map<String, String> shortcuts = new HashMap<>();
    private final Map<String, String> dedicated = new HashMap<>();
    private final Map<String, Integer> attempts = new HashMap<>();
    private final Map<String, String> owners = new HashMap<>();

    static synchronized NoticeChannels forApp(String key) {
        if (!apps.containsKey(key)) apps.put(key, new NoticeChannels());
        return apps.get(key);
    }

    static synchronized void reset() { apps.clear(); }

    synchronized boolean observe(String group, String channel, String shortcut, boolean verified, boolean separate) {
        if (channel == null) return false;
        String label = group == null ? "" : group;
        if (!owners.containsKey(channel)) owners.put(channel, label);
        else if (!label.equals(owners.get(channel))) owners.put(channel, "");
        if (shortcut != null && !shortcut.isEmpty()) {
            if (!shortcutOwners.containsKey(shortcut)) shortcutOwners.put(shortcut, label);
            else if (!label.equals(shortcutOwners.get(shortcut))) shortcutOwners.put(shortcut, "");
        }
        if (group == null) return false;
        channels.put(group, channel);
        dedicated.remove(group);
        if (!verified || !group.equals(shortcutOwners.get(shortcut))) return false;
        if (shortcuts.containsKey(group) && !shortcut.equals(shortcuts.get(group))) {
            shortcuts.put(group, "");
            return false;
        }
        shortcuts.put(group, shortcut);
        if (separate && group.equals(owners.get(channel))) dedicated.put(group, channel);
        return true;
    }

    synchronized String settingsChannel(String group) {
        String channel = dedicated.get(group);
        return channel != null && group.equals(owners.get(channel)) && verified(group) ? channel : null;
    }

    private boolean verified(String group) {
        return group.equals(shortcutOwners.get(shortcuts.get(group)));
    }

    synchronized void requested(String group) {
        attempts.put(group, attempts.containsKey(group) ? attempts.get(group) + 1 : 1);
    }

    synchronized JSONArray details() throws JSONException {
        JSONArray out = new JSONArray();
        for (String group : channels.keySet()) {
            String channel = channels.get(group);
            out.put(new JSONObject().put("name", group)
                .put("shared", !group.equals(owners.get(channel)))
                .put("dedicated", settingsChannel(group) != null)
                .put("verified", verified(group))
                .put("attempts", attempts.containsKey(group) ? attempts.get(group) : 0));
        }
        return out;
    }
}
