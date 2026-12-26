package cn.edu.csu.companion;

import static org.junit.Assert.*;

import android.app.Notification;
import android.content.SharedPreferences;
import android.os.Bundle;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;

public class NoticeProbeTest {
    private SharedPreferences prefs;

    @Before public void start() {
        prefs = InstrumentationRegistry.getInstrumentation().getTargetContext()
            .getSharedPreferences("notice-test", 0);
        prefs.edit().clear().commit();
    }

    private Notification notice(String title, String text) {
        Notification n = new Notification();
        n.extras.putCharSequence(Notification.EXTRA_TITLE, title);
        n.extras.putCharSequence(Notification.EXTRA_TEXT, text);
        return n;
    }

    @Test public void sharedChannelsAndReusedShortcutsAreNotIndependent() throws Exception {
        NoticeChannels info = new NoticeChannels();
        assertFalse(info.observe("甲", "general", null, false, false));
        assertNull(info.settingsChannel("甲"));
        assertTrue(info.observe("乙", "specific", "s1", true, true));
        assertEquals("specific", info.settingsChannel("乙"));
        assertFalse(info.observe(null, "specific", "s2", false, false));
        assertNull(info.settingsChannel("乙"));
        assertFalse(info.observe(null, "general", "s1", false, false));
        assertFalse(info.observe("乙", "specific", "s1", true, true));
        assertFalse(info.observe("甲", "general", "s1", true, false));
        assertTrue(info.details().toString().contains("\"shared\":true"));
    }

    @Test public void authorizedButDisconnectedCanQueueWithoutLosingLastRunOnDeniedAccess() {
        assertTrue(NoticeProbe.arm(prefs, true, "实验群", "", false));
        assertTrue(prefs.getBoolean("running", false));
        assertFalse(NoticeProbe.arm(prefs, false, "其他群", "", true));
        assertEquals("实验群", prefs.getString("wx", ""));
        assertFalse(prefs.getBoolean("dismiss", true));
        NoticeProbe.stop(prefs);
        assertFalse(prefs.getBoolean("running", true));
    }

    @Test public void groupOnlyDismissalRequiresExplicitEvidence() throws Exception {
        NoticeProbe.start(prefs, "甲群\n乙群", "");
        Notification n = notice("乙群", "同学：文字");
        assertEquals("乙群", NoticeProbe.record(prefs, "com.tencent.mm", n, 2));
        assertFalse(NoticeProbe.groupEvidence(n, "乙群"));
        n.extras.putCharSequence(Notification.EXTRA_CONVERSATION_TITLE, "乙群");
        n.extras.putBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION, true);
        assertTrue(NoticeProbe.groupEvidence(n, "乙群"));
        assertFalse(NoticeProbe.groupEvidence(n, "甲群"));
        n.flags = Notification.FLAG_GROUP_SUMMARY;
        assertFalse(NoticeProbe.groupEvidence(n, "乙群"));
        assertNull(NoticeProbe.record(prefs, "com.tencent.mm", n, 3));
        assertNull(NoticeProbe.record(prefs, "com.tencent.mm", notice("朋友", "私聊"), 4));
        assertFalse(prefs.getAll().toString().contains("私聊"));
    }

    @Test public void disabledAndUnrelatedNotificationsNeverStoreContent() throws Exception {
        Notification n = notice("课程群", "private-secret");
        NoticeProbe.record(prefs, "com.tencent.mm", n, 1);
        assertTrue(prefs.getAll().isEmpty());
        NoticeProbe.start(prefs, "课程群", "");
        NoticeProbe.record(prefs, "com.tencent.mobileqq", n, 2);
        NoticeProbe.record(prefs, "other.package", n, 3);
        NoticeProbe.record(prefs, "com.tencent.mm", notice("课程群2", "private-secret"), 4);
        assertFalse(prefs.getAll().toString().contains("private-secret"));
        assertFalse(NoticeProbe.report(prefs, "wx").has("posts"));
        assertFalse(NoticeProbe.report(prefs, "qq").has("posts"));
    }

    @Test public void silentUpdatesDeduplicateAndRetainChangedText() throws Exception {
        NoticeProbe.start(prefs, "课程群", "");
        Notification n = notice("课程群 (2条新消息)", "[2条]同学：今晚实验");
        n.flags = Notification.FLAG_ONLY_ALERT_ONCE;
        NoticeProbe.record(prefs, "com.tencent.mm", n, 100);
        NoticeProbe.record(prefs, "com.tencent.mm", n, 101);
        NoticeProbe.record(prefs, "com.tencent.mm", notice("课程群", "地点改为404"), 102);
        JSONObject r = NoticeProbe.report(prefs, "wx");
        assertFalse(r.has("matched"));
        assertFalse(r.has("readable"));
        assertEquals(2, r.getJSONArray("samples").length());
        assertTrue(r.getJSONArray("samples").toString().contains("404"));
        NoticeProbe.clear(prefs);
        assertFalse(NoticeProbe.report(prefs, "wx").has("posts"));
        assertFalse(prefs.getAll().toString().contains("404"));
    }

    @Test public void summaryAndHiddenPreviewAreNotMessages() throws Exception {
        NoticeProbe.start(prefs, "", "测试群");
        Notification summary = notice("测试群", "other-private");
        summary.flags = Notification.FLAG_GROUP_SUMMARY;
        NoticeProbe.record(prefs, "com.tencent.mobileqq", summary, 1);
        NoticeProbe.record(prefs, "com.tencent.mobileqq", notice("测试群", "你收到了一条消息"), 2);
        NoticeProbe.record(prefs, "com.tencent.mobileqq", notice("测试群", null), 3);
        JSONObject r = NoticeProbe.report(prefs, "qq");
        assertFalse(r.has("posts"));
        assertFalse(r.has("summary"));
        assertEquals(0, r.getJSONArray("samples").length());
        assertFalse(prefs.getAll().toString().contains("other-private"));
    }

    @Test public void messagingStyleOnlyAddsNewEntriesAndRespectsStop() throws Exception {
        NoticeProbe.start(prefs, "", "测试群");
        Notification n = notice("甲", "irrelevant");
        n.extras.putCharSequence(Notification.EXTRA_CONVERSATION_TITLE, "测试群");
        Bundle one = new Bundle();
        long start = prefs.getLong("since", 0);
        one.putCharSequence("text", "实验"); one.putLong("time", start);
        Bundle two = new Bundle();
        two.putCharSequence("text", "考试"); two.putLong("time", start + 1);
        n.extras.putParcelableArray(Notification.EXTRA_MESSAGES, new Bundle[]{one});
        NoticeProbe.record(prefs, "com.tencent.mobileqq", n, 103);
        n.extras.putParcelableArray(Notification.EXTRA_MESSAGES, new Bundle[]{one, two});
        org.json.JSONArray added = new org.json.JSONArray();
        NoticeProbe.record(prefs, "com.tencent.mobileqq", n, 104, added);
        assertEquals(1, added.length());
        assertEquals("考试", added.getJSONObject(0).getString("text"));
        NoticeProbe.stop(prefs);
        NoticeProbe.record(prefs, "com.tencent.mobileqq", notice("测试群", "private-secret"), 105);
        assertEquals(2, NoticeProbe.report(prefs, "qq").getJSONArray("samples").length());
        assertFalse(prefs.getAll().toString().contains("private-secret"));
        NoticeProbe.start(prefs, "另一个群", "");
        assertEquals(0, NoticeProbe.report(prefs, "qq").getJSONArray("samples").length());
    }
}
