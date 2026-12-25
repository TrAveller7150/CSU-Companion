package cn.edu.csu.companion;

import android.content.Context;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.List;
import org.json.*;
import org.junit.Test;
import static org.junit.Assert.*;

public class PhoneAiTest {
    @Test public void registersAnalysisPlugin() {
        try (androidx.test.core.app.ActivityScenario<MainActivity> scenario =
                 androidx.test.core.app.ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(a->assertNotNull(a.getBridge().getPlugin("PhoneAnalysis")));
        }
    }

    @Test public void sealedKeyAndSharedPrompt() throws Exception {
        Context c=InstrumentationRegistry.getInstrumentation().getTargetContext();
        String test="synthetic-secret-for-test";
        String blob=PhoneModel.seal(test);
        assertFalse(blob.contains(test));
        assertEquals(test,PhoneModel.open(blob));
        try(java.io.InputStream stream=c.getAssets().open("academic-prompt.txt")) { assertTrue(stream.available()>500); }
    }

    @Test public void sharedAgentTools() throws Exception {
        Context c=InstrumentationRegistry.getInstrumentation().getTargetContext();
        try (java.io.InputStream stream=c.getAssets().open("agent-tools.json");
             java.util.Scanner scan=new java.util.Scanner(stream,"UTF-8")) {
            JSONObject tools=new JSONObject(scan.useDelimiter("\\A").next());
            assertEquals(7,tools.toJSONArray(tools.names()).length());
            assertEquals("create_event",tools.getJSONObject("create_event").getJSONObject("function").getString("name"));
            assertTrue(tools.has("cancel_event") && tools.has("update_event"));
        }
    }

    @Test public void redactsAndBoundsMemory() throws Exception {
        JSONObject info=new JSONObject().put("aliases",new JSONObject().put("VIS","可视化技术"))
            .put("semesterCourses",new JSONArray().put("可视化技术")).put("firstMonday","2026-09-07")
            .put("history",new JSONArray().put(new JSONArray().put("高数").put("机密")));
        JSONObject input=PhoneModel.input(info,"VIS课程群",new JSONArray()
            .put(new JSONArray().put("2026-12-25 09:00").put("提交 123456789 https://example.com")));
        assertFalse(input.toString().contains("123456789"));
        assertFalse(input.toString().contains("example.com"));
        assertFalse(input.toString().contains("机密"));
        assertEquals("可视化技术",input.getString("course"));
        assertTrue(PhoneModel.skip("[文件]考试签到表.pdf"));
        assertFalse(PhoneModel.skip("今天下午实验课"));
    }

    @Test public void titleOnlyNotificationStaysLocal() throws Exception {
        Context base=InstrumentationRegistry.getInstrumentation().getTargetContext();
        Context isolated=new android.content.ContextWrapper(base) {
            @Override public android.content.SharedPreferences getSharedPreferences(String name,int mode) {
                return base.getSharedPreferences("test-short-lab",mode);
            }
        };
        android.content.SharedPreferences prefs=AnalysisJob.prefs(isolated);
        long now=System.currentTimeMillis();
        JSONArray samples=new JSONArray().put(new JSONObject().put("time",now).put("group","测试群")
            .put("text","明天早上上实验课").put("verified",false));
        prefs.edit().clear().apply();
        try {
            AnalysisJob.collect(isolated,"qq","测试群",samples,1);
            assertFalse(prefs.contains("results"));
            prefs.edit().putLong("enabledAt",now).apply();
            AnalysisJob.collect(isolated,"qq","测试群",samples,1);
            AnalysisJob.collect(isolated,"qq","测试群",samples,1);
            JSONArray results=new JSONArray(prefs.getString("results","[]"));
            assertEquals(1,results.length());
            assertTrue(results.getJSONObject(0).getBoolean("localOnly"));
            assertFalse(prefs.contains("queue"));
        } finally { prefs.edit().clear().apply(); }
    }

    @Test public void shortLabEvidence() {
        assertTrue(AnalysisJob.shortLab("老师：明天早上上实验课"));
        assertFalse(AnalysisJob.shortLab("明天早上不上实验课"));
        assertFalse(AnalysisJob.shortLab("明天早上上实验课吗？"));
    }

    @Test public void priorityPreservesContext() throws Exception {
        JSONArray items=new JSONArray();
        for(int i=0;i<4;i++) items.put(new JSONObject().put("time",1700000000000L+i)
            .put("group","班群").put("platform",i<2?"qq":"wx").put("arrival",1000+i)
            .put("text",i==3?"今天下午实验课":"上课吗？"));
        List<JSONObject> block=AnalysisJob.next(items);
        assertEquals(2,block.size());
        assertEquals("wx",block.get(0).getString("platform"));
        assertEquals(0,AnalysisJob.due(block));
        for(JSONObject m:block) m.put("done",true);
        assertEquals(121001,AnalysisJob.due(AnalysisJob.next(items)));
    }
}
