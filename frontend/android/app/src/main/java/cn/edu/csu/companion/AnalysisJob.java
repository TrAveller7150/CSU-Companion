package cn.edu.csu.companion;

import android.app.job.*;
import android.content.*;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import org.json.*;

public final class AnalysisJob extends JobService {
    static final ExecutorService worker = Executors.newSingleThreadExecutor();
    static final int JOB = 14001;
    private volatile boolean stopped;
    static volatile boolean running;

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("phone-analysis", MODE_PRIVATE);
    }

    static synchronized void pause(Context c) {
        SharedPreferences p=prefs(c);
        p.edit().remove("queue").remove("enabledAt").remove("error")
            .putLong("generation",p.getLong("generation",0)+1).apply();
        c.getSystemService(JobScheduler.class).cancel(JOB);
    }

    static boolean urgent(String text) {
        return text.matches("(?s).*(紧急|立即|临时|取消|调课|停课|改到|提前|(?:今天|今日|今晚|明早|马上).*(?:实验|考试|截止|上课|提交)).*");
    }

    static boolean shortLab(String text) {
        return text.matches("(?:[^：:\\n]{1,25}[：:]\\s*)?(今天|明天|后天)(上午|早上|下午|晚上)(上|是)?(实验课|上机课)[。！!]*");
    }

    static synchronized void collect(Context c, String platform, String group, JSONArray samples, int added) throws JSONException {
        SharedPreferences p=prefs(c);
        long since=p.getLong("enabledAt",0);
        if (since==0) return;
        JSONArray queue=new JSONArray(p.getString("queue","[]"));
        JSONArray results=new JSONArray(p.getString("results","[]"));
        int resultCount=results.length();
        int before=queue.length();
        for (int i=Math.max(0,samples.length()-added);i<samples.length();i++) {
            JSONObject m=samples.getJSONObject(i);
            long time=m.getLong("time");
            String text=m.getString("text");
            if (!group.equals(m.optString("group")) || time<since ||
                time>System.currentTimeMillis()+60000 || PhoneModel.skip(text)) continue;
            boolean duplicate=false;
            for(int j=0;j<queue.length();j++) {
                JSONObject old=queue.getJSONObject(j);
                if (old.getString("platform").equals(platform) && old.getString("group").equals(group)
                    && old.getLong("time")==time && old.getString("text").equals(text)) {duplicate=true;break;}
            }
            if (duplicate) continue;
            if (!m.optBoolean("verified")) {
                if (!shortLab(text)) continue;
                // Local-only samples never enter the remote queue or its nearby context.
                String id="local-"+platform+"-"+time+"-"+group.hashCode()+"-"+text.hashCode();
                boolean known=false;
                for(int j=0;j<results.length();j++) if (id.equals(results.getJSONObject(j).optString("id"))) known=true;
                if (!known && results.length()<200) results.put(new JSONObject().put("id",id)
                    .put("platform",platform).put("group",group).put("localOnly",true)
                    .put("rows",new JSONArray().put(new JSONArray().put(PhoneModel.stamp(time)).put(text)))
                    .put("events",new JSONArray()));
                continue;
            }
            queue.put(m.put("platform",platform).put("arrival",System.currentTimeMillis()));
        }
        if (results.length()!=resultCount) p.edit().putString("results",results.toString()).apply();
        if (queue.length()==before) return;
        while(queue.length()>200) {
            int pos=0;
            while(pos<queue.length() && !queue.getJSONObject(pos).optBoolean("done")) pos++;
            if (pos==queue.length()) {p.edit().putBoolean("overflow",true).apply(); pos=0;}
            queue.remove(pos);
        }
        p.edit().putString("queue",queue.toString()).apply();
        if (!running && !p.contains("error")) schedule(c,queue);
    }

    static List<JSONObject> next(JSONArray queue) throws JSONException {
        Map<String,List<JSONObject>> groups=new LinkedHashMap<>();
        for(int i=0;i<queue.length();i++) {
            JSONObject m=queue.getJSONObject(i);
            if (m.optBoolean("done")) continue;
            String key=m.getString("platform")+PhoneModel.stamp(m.getLong("time")).substring(0,10)+m.getString("group");
            if (!groups.containsKey(key)) groups.put(key,new ArrayList<>());
            groups.get(key).add(m);
        }
        List<JSONObject> best=new ArrayList<>();
        for(List<JSONObject> group:groups.values()) {
            if (best.isEmpty() || due(group)<due(best)) best=group;
        }
        Collections.sort(best,(a,b)->Long.compare(a.optLong("time"),b.optLong("time")));
        int size=0;
        for(int i=0;i<best.size();i++) {
            size+=best.get(i).getString("text").length();
            if (size>4800 || i>=45) return best.subList(0,i);
        }
        return best;
    }

    static long due(List<JSONObject> block) {
        long latest=0, earliest=Long.MAX_VALUE;
        for(JSONObject m:block) {
            if (urgent(m.optString("text")) || shortLab(m.optString("text"))) return 0;
            latest=Math.max(latest,m.optLong("arrival"));
            earliest=Math.min(earliest,m.optLong("arrival"));
        }
        return Math.min(latest+120000,earliest+600000);
    }

    static void schedule(Context c, JSONArray queue) throws JSONException {
        List<JSONObject> block=next(queue);
        if (block.isEmpty()) return;
        long delay=Math.max(0,due(block)-System.currentTimeMillis());
        JobInfo job=new JobInfo.Builder(JOB,new ComponentName(c,AnalysisJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setMinimumLatency(delay).build();
        if(c.getSystemService(JobScheduler.class).schedule(job)==JobScheduler.RESULT_FAILURE)
            prefs(c).edit().putString("error","系统未能安排后台分析，请重试").apply();
    }

    private static JSONArray nearby(JSONArray queue, JSONObject first) throws JSONException {
        JSONArray rows=new JSONArray();
        for(int i=queue.length()-1;i>=0 && rows.length()<3;i--) {
            JSONObject m=queue.getJSONObject(i);
            long delta=first.getLong("time")-m.getLong("time");
            if (!m.optBoolean("done") || delta<0 || delta>3600000 ||
                !first.getString("platform").equals(m.getString("platform")) ||
                !first.getString("group").equals(m.getString("group"))) continue;
            String when=PhoneModel.stamp(m.getLong("time"));
            if(when.substring(0,10).equals(PhoneModel.stamp(first.getLong("time")).substring(0,10)))
                rows.put(new JSONArray().put(when).put(PhoneModel.clean(m.getString("text"))));
        }
        return rows;
    }

    @Override public boolean onStartJob(JobParameters params) {
        stopped=false;
        running=true;
        worker.execute(()-> {
            SharedPreferences p=prefs(this);
            long generation=p.getLong("generation",0);
            try {
                if (!p.contains("enabledAt") || !NoticeListener.prefs(this).getBoolean("running",false)
                    || p.contains("error") || stopped) return;
                JSONArray queue=new JSONArray(p.getString("queue","[]"));
                List<JSONObject> block=next(queue);
                if (block.isEmpty() || due(block)>System.currentTimeMillis()) return;
                JSONObject first=block.get(0);
                JSONObject info=new JSONObject(p.getString("context","{}")).put("nearby",nearby(queue,first));
                JSONArray rows=new JSONArray();
                for(JSONObject m:block)
                    rows.put(new JSONArray().put(PhoneModel.stamp(m.getLong("time"))).put(m.getString("text")));
                String group=first.getString("group");
                JSONObject input=PhoneModel.input(info,group,rows);
                String token=PhoneModel.open(p.getString("token",""));
                if (stopped || generation!=p.getLong("generation",0)) return;
                JSONArray events=PhoneModel.request(this,token,p.getString("model",""),input);
                synchronized(AnalysisJob.class) {
                    if (generation!=p.getLong("generation",0)) return;
                    JSONArray live=new JSONArray(p.getString("queue","[]"));
                    Set<String> sent=new HashSet<>();
                    for(JSONObject m:block) sent.add(m.toString());
                    for(int i=0;i<live.length();i++) {
                        JSONObject m=live.getJSONObject(i);
                        if(sent.contains(m.toString())) m.put("done",true);
                    }
                    JSONObject result=new JSONObject().put("id",UUID.randomUUID().toString())
                        .put("platform",first.getString("platform")).put("group",group)
                        .put("rows",rows).put("events",events).put("nearby",info.get("nearby"));
                    JSONArray results=new JSONArray(p.getString("results","[]"));
                    if(events.length()>0 || rows.toString().contains("实验课") || rows.toString().contains("上机"))
                        results.put(result);
                    p.edit().putString("queue",live.toString()).putString("results",results.toString())
                        .putLong("last",System.currentTimeMillis()).apply();
                }
            } catch(Exception e) {
                if(generation==p.getLong("generation",0)) p.edit().putString("error",PhoneModel.error(e)).apply();
            } finally {
                if (!stopped) jobFinished(params,false);
                synchronized(AnalysisJob.class) {
                    running=false;
                    if(!stopped && p.contains("enabledAt") && !p.contains("error")) {
                        try { schedule(this,new JSONArray(p.getString("queue","[]"))); }
                        catch(Exception ex) {p.edit().putString("error","后台队列异常，请重新开启").apply();}
                    }
                }
            }
        });
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) { stopped=true; return prefs(this).contains("enabledAt"); }
}
