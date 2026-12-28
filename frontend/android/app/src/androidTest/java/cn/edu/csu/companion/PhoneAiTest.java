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
            assertEquals(10,tools.toJSONArray(tools.names()).length());
            assertEquals("create_event",tools.getJSONObject("create_event").getJSONObject("function").getString("name"));
            assertTrue(tools.has("cancel_event") && tools.has("update_event"));
        }
    }

    @Test public void scopedReads() throws Exception {
        Context c=InstrumentationRegistry.getInstrumentation().getTargetContext();
        long now=System.currentTimeMillis();
        JSONObject info=new JSONObject().put("semesterCourses",new JSONArray().put("生态学"))
            .put("aliases",new JSONObject().put("生态","生态学"))
            .put("notes",new JSONObject().put("生态学",new JSONArray().put("本人负责")))
            .put("schedule",new JSONArray().put(new JSONArray().put("2026-12-22").put(5).put(6).put("生态学").put("lab").put("302")));
        JSONArray queue=new JSONArray();
        for(int i=0;i<6;i++) queue.put(new JSONObject().put("time",i==1?now+1:now-1000)
            .put("platform",i==2?"wx":"qq").put("group",i==3?"其他":"班群")
            .put("done",i!=4).put("verified",i!=5).put("text","实验 "+i+" 123456789"));
        PhoneReads reads=new PhoneReads(c,info,queue,"qq","班群",now);
        assertFalse(reads.tools().toString().contains("create_event"));
        assertFalse(reads.tools().toString().contains("get_tasks"));
        assertTrue(reads.query("get_memory",new JSONObject().put("course","生态")).contains("本人负责"));
        assertTrue(reads.query("get_schedule",new JSONObject().put("date","2026-12-22").put("period","afternoon")).contains("302"));
        assertTrue(reads.query("get_schedule",new JSONObject().put("date","2026-12-22").put("period","afternoon")).contains("已查"));
        String result=reads.query("search_messages",new JSONObject().put("keyword","实 验"));
        assertTrue(result.contains("实验 0"));
        assertFalse(result.contains("123456789"));
        for(int i=1;i<6;i++) assertFalse(result.contains("实验 "+i));
        assertFalse(reads.tools().toString().contains("search_messages"));
        queue.getJSONObject(0).put("text","生态实验");
        PhoneReads expanded=new PhoneReads(c,info,queue,"qq","班群",now);
        assertTrue(expanded.query("search_messages",new JSONObject().put("keyword","生态学")).contains("生态实验"));
        PhoneReads manual=new PhoneReads(c,info,queue,"","",now);
        assertFalse(manual.tools().toString().contains("search_messages"));
        for (String key:new String[]{"cancel_event","search_messages","get_schedule"}) {
            try { manual.query(key,new JSONObject().put("group","其他")); fail(); }
            catch(IllegalArgumentException expected) {}
        }
    }

    @Test public void replacementPromptAndScopedGroup() throws Exception {
        Context c=InstrumentationRegistry.getInstrumentation().getTargetContext();
        JSONObject info=new JSONObject().put("semesterCourses",new JSONArray().put("图形学"))
            .put("firstMonday","2026-09-07").put("aliases",new JSONObject())
            .put("bindings",new JSONObject().put("qq:GFX群","图形学"));
        JSONArray rows=new JSONArray().put(new JSONArray().put("2026-12-14").put("后四周的实验放两天下午做完"));
        JSONObject input=PhoneModel.input(info,"qq","GFX群",rows);
        assertEquals("图形学",input.getString("course"));
        assertFalse(input.toString().contains("GFX群"));
        assertEquals("",PhoneModel.input(info,"wx","GFX群",rows).getString("course"));
        PhoneModel.request(c,"test",input,null,body->{
            assertTrue(body.getJSONArray("messages").getJSONObject(0).getString("content").contains("replace_lessons"));
            assertFalse(body.has("tools"));
            return new JSONObject().put("content","{\"events\":[]}");
        });
    }

    @Test public void boundedExtraction() throws Exception {
        Context c=InstrumentationRegistry.getInstrumentation().getTargetContext();
        JSONObject info=new JSONObject().put("semesterCourses",new JSONArray().put("生态学"))
            .put("aliases",new JSONObject()).put("firstMonday","2026-09-07")
            .put("teachers",new JSONObject().put("生态学",new JSONArray().put("李老师")))
            .put("notes",new JSONObject().put("生态学",new JSONArray().put("本人负责")));
        PhoneReads reads=new PhoneReads(c,info,new JSONArray(),"","",0);
        JSONObject input=PhoneModel.input(info,"班群",new JSONArray().put(new JSONArray().put("2026-12-21").put("李老师的课明天上机")));
        assertFalse(input.toString().contains("本人负责"));
        int[] turns={0};
        JSONArray events=PhoneModel.request(c,"test",input,reads,body->{
            int i=turns[0]++;
            assertTrue(body.toString().contains("events"));
            if(i==2) {
                assertFalse(body.has("tools"));
                assertTrue(body.toString().contains("已查过"));
                assertTrue(body.toString().contains("生态学"));
                return new JSONObject().put("content","{\"events\":[]}");
            }
            assertTrue(body.has("tools"));
            JSONObject fn=new JSONObject().put("name","get_course").put("arguments","{\"teacher\":\"李老师\"}");
            return new JSONObject().put("tool_calls",new JSONArray().put(new JSONObject().put("id","x"+i).put("function",fn)));
        });
        assertEquals(0,events.length());
        assertEquals(3,turns[0]);
        turns[0]=0;
        PhoneModel.request(c,"test",input,reads,body->{
            turns[0]++;
            return new JSONObject().put("content","{\"events\":[]}");
        });
        assertEquals(1,turns[0]);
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

    @Test public void windowIsScopedAndNeverConsumesTheNextBlock() throws Exception {
        long t=1700000000000L;
        JSONArray items=new JSONArray();
        for(int i=0;i<48;i++) items.put(new JSONObject().put("time",t+i)
            .put("group","班群").put("platform","qq").put("verified",true)
            .put("text","消息"+i+" 123456789"));
        List<JSONObject> first=AnalysisJob.next(items);
        assertEquals(45,first.size());
        JSONObject window=AnalysisJob.window(items,first);
        assertFalse(window.has("before"));
        assertEquals(2,window.getJSONArray("after").length());
        assertEquals("消息45 [隐去]",window.getJSONArray("after").getJSONArray(0).getString(1));
        for(JSONObject m:first) m.put("done",true);
        List<JSONObject> second=AnalysisJob.next(items);
        assertEquals(3,second.size());
        for(String key:new String[]{"platform","group","verified","time","text"}) {
            JSONObject extra=new JSONObject(items.getJSONObject(0).toString()).put("time",t+44);
            if(key.equals("verified")) extra.put(key,false);
            else if(key.equals("time")) extra.put(key,t+3601000);
            else extra.put(key,key.equals("text")?"[文件]私人资料":"其他");
            items.put(extra);
        }
        window=AnalysisJob.window(items,second);
        assertEquals(3,window.getJSONArray("before").length());
        assertEquals("消息42 [隐去]",window.getJSONArray("before").getJSONArray(0).getString(1));
        assertFalse(window.has("after"));
    }

    @Test public void characterBoundaryAndEqualTimestamps() throws Exception {
        Context c=InstrumentationRegistry.getInstrumentation().getTargetContext();
        JSONObject info=new JSONObject().put("semesterCourses",new JSONArray())
            .put("aliases",new JSONObject()).put("firstMonday","2026-09-07");
        long t=1798417080000L;
        String text=new String(new char[4800]).replace('\0','文');
        JSONObject first=new JSONObject().put("time",t).put("text",text).put("verified",true)
            .put("platform","wx").put("group","班群");
        JSONArray items=new JSONArray().put(first).put(new JSONObject(first.toString()).put("text","后文"));
        List<JSONObject> block=AnalysisJob.next(items);
        assertEquals(1,block.size());
        JSONArray rows=new JSONArray().put(new JSONArray().put(PhoneModel.stamp(t)).put(text));
        JSONObject input=AnalysisJob.modelInput(info,items,block,rows);
        assertEquals(1,input.getJSONArray("messages").length());
        assertEquals("后文",input.getJSONObject("context").getJSONObject("window")
            .getJSONArray("after").getJSONArray(0).getString(1));
        PhoneModel.request(c,"test",input,null,body->{
            assertTrue(body.getJSONArray("messages").getJSONObject(0).getString("content").contains("context.window"));
            return new JSONObject().put("content","{\"events\":[]}");
        });
        first.put("done",true);
        assertEquals(140,AnalysisJob.window(items,AnalysisJob.next(items)).getJSONArray("before")
            .getJSONArray(0).getString(1).length());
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
