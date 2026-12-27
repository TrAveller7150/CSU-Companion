package cn.edu.csu.companion;

import android.content.SharedPreferences;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.UUID;
import org.json.*;

@CapacitorPlugin(name="PhoneAnalysis")
public class AnalysisPlugin extends Plugin {
    private SharedPreferences prefs() { return AnalysisJob.prefs(getContext()); }

    @PluginMethod public void status(PluginCall call) {
        try {
            SharedPreferences p=prefs();
            JSObject data=new JSObject();
            data.put("configured",p.contains("token"));
            data.put("model",p.getString("model","deepseek-flash"));
            data.put("enabled",p.contains("enabledAt"));
            data.put("running",AnalysisJob.running);
            data.put("last",p.getLong("last",0));
            data.put("error",p.getString("error",""));
            data.put("overflow",p.getBoolean("overflow",false));
            data.put("listening",NoticeListener.prefs(getContext()).getBoolean("running",false) && NoticeListener.connected);
            JSONArray queue=new JSONArray(p.getString("queue","[]"));
            int count=0;
            java.util.Set<String> scopes=new java.util.LinkedHashSet<>();
            for(int i=0;i<queue.length();i++) {
                JSONObject m=queue.getJSONObject(i);
                if(!m.optBoolean("done")) count++;
                else if(m.optBoolean("verified")) scopes.add(m.getString("platform")+":"+m.getString("group"));
            }
            data.put("scopes",new JSONArray(scopes));
            data.put("pending",count);
            data.put("results",new JSONArray(p.getString("results","[]")));
            call.resolve(data);
        } catch(Exception e) { call.reject("无法读取分析状态"); }
    }

    @PluginMethod public void context(PluginCall call) {
        JSObject info=call.getObject("info");
        if(info==null || info.optString("semester").isEmpty()) {call.reject("请先导入课表");return;}
        synchronized(AnalysisJob.class) {
            SharedPreferences p=prefs();
            String term=info.optString("semester")+"|"+info.optString("firstMonday");
            if(!term.equals(p.getString("term",""))) {
                AnalysisJob.pause(getContext());
                p.edit().remove("results").remove("last").remove("overflow").apply();
            }
            p.edit().putString("term",term).putString("context",info.toString()).apply();
        }
        call.resolve();
    }

    @PluginMethod public void configure(PluginCall call) {
        String token=call.getString("key","").trim(), model=call.getString("model","").trim();
        if (!model.matches("[A-Za-z0-9._-]{1,80}") || !token.matches("[!-~]{8,256}")) {
            call.reject("请检查模型名称与 API Key");return;
        }
        AnalysisJob.worker.execute(()->{
            try {
                JSONObject example=new JSONObject().put("semesterCourses",new JSONArray()).put("aliases",new JSONObject())
                    .put("firstMonday","2026-09-07");
                JSONArray rows=new JSONArray().put(new JSONArray().put("2026-09-08 10:00").put("收到"));
                PhoneModel.request(getContext(),model,PhoneModel.input(example,"",rows),null,body->PhoneModel.send(token,body));
                String encrypted=PhoneModel.seal(token);
                AnalysisJob.pause(getContext());
                prefs().edit().putString("token",encrypted).putString("model",model).apply();
                call.resolve();
            } catch(Exception e) { call.reject(PhoneModel.error(e)); }
        });
    }

    @PluginMethod public void control(PluginCall call) {
        synchronized(AnalysisJob.class) {
            SharedPreferences p=prefs();
            try {
                switch(call.getString("action","")) {
                    case "enable":
                        if(!p.contains("token") || !p.contains("context") || !NoticeListener.connected ||
                            !NoticeListener.prefs(getContext()).getBoolean("running",false)) {
                            call.reject("请先配置模型并开始群通知监听");return;
                        }
                        p.edit().putLong("enabledAt",System.currentTimeMillis()).remove("overflow").apply();
                        break;
                    case "pause": AnalysisJob.pause(getContext()); break;
                    case "forget":
                        AnalysisJob.pause(getContext());
                        p.edit().remove("token").remove("model").remove("results").remove("last").remove("overflow").apply();
                        break;
                    case "retry":
                        if (!p.contains("enabledAt")) {call.reject("自动分析已关闭");return;}
                        p.edit().remove("error").apply();
                        AnalysisJob.schedule(getContext(),new JSONArray(p.getString("queue","[]")));
                        break;
                    case "ack":
                        JSONArray results=new JSONArray(p.getString("results","[]"));
                        for(int i=results.length()-1;i>=0;i--)
                            if(results.getJSONObject(i).getString("id").equals(call.getString("id"))) results.remove(i);
                        p.edit().putString("results",results.toString()).apply();
                        break;
                    default: call.reject("未知操作");return;
                }
                call.resolve();
            } catch(Exception e) {call.reject("未能更新设置");}
        }
    }

    @PluginMethod public void analyze(PluginCall call) {
        String text=call.getString("text","").trim();
        long time=call.getData().optLong("time",0L);
        if (text.isEmpty() || text.length()>4000 || time<1 || PhoneModel.skip(text)) {
            call.reject("请提供包含具体通知的正文，单独的文件名不会生成任务");return;
        }
        AnalysisJob.worker.execute(()->{
            try {
                SharedPreferences p=prefs();
                JSONObject info=new JSONObject(p.getString("context","{}"));
                JSONArray rows=new JSONArray();
                for (String line:text.split("\\r?\\n")) {
                    if(!PhoneModel.skip(line)) rows.put(new JSONArray().put(PhoneModel.stamp(time).substring(0,10)).put(line.trim()));
                }
                if(rows.length()==0 || rows.length()>45)
                    throw new PhoneModel.ModelError("请提供 1 至 45 行有效通知");
                String token=PhoneModel.open(p.getString("token",""));
                String[] scope=call.getString("scope","").split(":",2);
                PhoneReads reads=scope.length==2 && call.getBoolean("command",false) ?
                    new PhoneReads(getContext(),info,new JSONArray(p.getString("queue","[]")),scope[0],scope[1],System.currentTimeMillis()) :
                    new PhoneReads(getContext(),info,new JSONArray(),"","",0);
                if (call.getBoolean("command",false)) {
                    JSONObject fn=PhoneModel.command(token,
                        p.getString("model",""),PhoneModel.input(info,scope.length==2?scope[0]:"",scope.length==2?scope[1]:"",rows)
                            .put("history",PhoneModel.clean(call.getString("history",""))),reads,call.getBoolean("final",false));
                    JSObject command=new JSObject();
                    command.put("id",UUID.randomUUID().toString());
                    String name=fn.getString("name");
                    command.put("name",name);
                    JSONObject args=new JSONObject(fn.getString("arguments"));
                    command.put("args",args);
                    if(name.equals("search_messages") || name.equals("get_course") || name.equals("get_memory"))
                        command.put("readResult",reads.query(name,args));
                    call.resolve(command);
                    return;
                }
                JSONArray events=PhoneModel.request(getContext(),p.getString("model",""),
                    PhoneModel.input(info,"",rows),reads,body->PhoneModel.send(token,body));
                JSObject result=new JSObject();
                result.put("id",UUID.randomUUID().toString());
                result.put("platform","manual");
                result.put("group","手动补充");
                result.put("rows",rows);
                result.put("events",events);
                call.resolve(result);
            } catch(Exception e) { call.reject(PhoneModel.error(e)); }
        });
    }
}
