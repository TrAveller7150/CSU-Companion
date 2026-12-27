package cn.edu.csu.companion;

import android.content.Context;
import org.json.*;
import java.util.*;
import java.text.SimpleDateFormat;

// A read session is scoped by the app. Model parameters cannot select another inbox.
final class PhoneReads {
    final JSONObject specs, info;
    final JSONArray prior=new JSONArray();
    private final Set<String> seen=new HashSet<>();
    private boolean found;
    private final String groupCourse;
    final boolean scoped;

    PhoneReads(Context context,JSONObject info,JSONArray queue,String platform,String group,long before) throws Exception {
        this.info=info;
        scoped=!platform.isEmpty() && !group.isEmpty();
        groupCourse=PhoneModel.groupCourse(info,platform,group);
        specs=new JSONObject(PhoneModel.read(context.getAssets().open("agent-tools.json")));
        if (platform.isEmpty() || group.isEmpty()) return;
        List<JSONObject> sorted=new ArrayList<>();
        for(int i=0;i<queue.length();i++) {
            JSONObject m=queue.getJSONObject(i);
            long delta=before-m.optLong("time");
            if (m.optBoolean("verified") && m.optBoolean("done") && delta>0 && delta<=90L*86400000 &&
                platform.equals(m.optString("platform")) && group.equals(m.optString("group")) &&
                !PhoneModel.skip(m.optString("text"))) sorted.add(m);
        }
        Collections.sort(sorted,(a,b)->Long.compare(b.optLong("time"),a.optLong("time")));
        for(JSONObject m:sorted) {
            String time=PhoneModel.stamp(m.getLong("time"));
            if(time.compareTo(info.optString("firstMonday",""))>=0)
                prior.put(new JSONArray().put(time).put(PhoneModel.clean(m.getString("text"))));
        }
    }

    boolean available(String key) {
        switch(key) {
            case "get_memory": return info.optJSONObject("notes")!=null && info.optJSONObject("notes").length()>0;
            case "search_messages": return prior.length()>0 && !found;
            case "get_course": return has("semesterCourses");
            case "get_schedule": return has("schedule");
            case "get_tasks": return has("history");
            default: return false;
        }
    }

    private boolean has(String key) {
        return info.optJSONArray(key)!=null && info.optJSONArray(key).length()>0;
    }

    JSONArray tools() throws JSONException {
        JSONArray tools=new JSONArray();
        for(String key:new String[]{"get_memory","get_course","get_schedule","get_tasks","search_messages"})
            if (available(key)) tools.put(specs.get(key));
        return tools;
    }

    private static void check(boolean ok) {
        if(!ok) throw new IllegalArgumentException();
    }

    private static long day(String date) throws Exception {
        check(date.matches("\\d{4}-\\d{2}-\\d{2}"));
        SimpleDateFormat format=new SimpleDateFormat("yyyy-MM-dd",Locale.ROOT);
        format.setTimeZone(TimeZone.getTimeZone("GMT+08:00"));
        format.setLenient(false);
        return format.parse(date).getTime();
    }

    private static String norm(String text) {
        return text.replaceAll("\\s+","").toLowerCase(Locale.ROOT);
    }

    String query(String name,JSONObject args) throws Exception {
        if ("search_messages".equals(name) && found) return "已查过同群消息";
        check(available(name));
        JSONObject schema=specs.getJSONObject(name).getJSONObject("function").getJSONObject("parameters");
        JSONArray required=schema.getJSONArray("required");
        for(int i=0;i<required.length();i++) check(args.has(required.getString(i)));
        TreeMap<String,String> params=new TreeMap<>();
        for(Iterator<String> it=args.keys();it.hasNext();) {
            String key=it.next();
            check(schema.getJSONObject("properties").has(key) && args.get(key) instanceof String);
            String value=args.getString(key).trim();
            check(value.length()<=100);
            if (!value.isEmpty()) params.put(key,value);
        }
        String course=args.optString("course","").trim();
        JSONObject aliases=info.optJSONObject("aliases");
        if(aliases!=null) course=aliases.optString(course,course);
        if(!course.isEmpty()) params.put("course",course);
        String word=norm(args.optString("keyword",""));
        if(!word.isEmpty()) params.put("keyword",word);
        if(!seen.add(name+params)) return "已查过，请依据已有结果判断。";
        JSONArray out=new JSONArray();
        if ("search_messages".equals(name)) {
            check(word.length()<=40);
            boolean byDay=word.matches("\\d{4}-\\d{2}-\\d{2}");
            Set<String> words=new LinkedHashSet<>(), matches=new HashSet<>();
            words.add(word);
            if(!byDay && aliases!=null) {
                String full=norm(aliases.optString(args.optString("keyword").trim(),word));
                if(!groupCourse.isEmpty() && norm(groupCourse).equals(full)) words.add("");
                words.add(full);
                for(Iterator<String> it=aliases.keys();it.hasNext();) {
                    String alias=it.next();
                    if(norm(aliases.getString(alias)).equals(full)) words.add(norm(alias));
                }
            }
            for(int i=0;i<prior.length() && out.length()<4;i++) {
                JSONArray row=prior.getJSONArray(i);
                String time=row.getString(0),text=row.getString(1);
                String compact=norm(text);
                int index=0;
                if(byDay) {
                    if(!time.startsWith(word)) continue;
                } else {
                    for(String term:words) {
                        index=compact.indexOf(term);
                        if(index>=0) break;
                    }
                    if(index<0) continue;
                }
                if(!matches.add(compact)) continue;
                int offset=Math.max(0,index-100),end=Math.min(offset+320,text.length());
                out.put(new JSONArray().put(time).put((offset>0?"…":"")+text.substring(offset,end)+(end<text.length()?"…":"")));
            }
            found=out.length()>0;
        } else if ("get_memory".equals(name)) {
            check(!course.isEmpty());
            JSONArray facts=info.getJSONObject("notes").optJSONArray(course);
            if(facts!=null) out=facts;
        } else if ("get_course".equals(name)) {
            String teacher=args.optString("teacher","").replace("老师","").trim();
            JSONArray names=info.getJSONArray("semesterCourses");
            JSONObject faculty=info.optJSONObject("teachers");
            for(int i=0;i<names.length();i++) {
                String n=names.getString(i);
                JSONArray teachers=faculty==null?null:faculty.optJSONArray(n);
                if (!course.isEmpty() && !n.contains(course)) continue;
                if (!teacher.isEmpty() && (teachers==null || !teachers.toString().contains(teacher))) continue;
                out.put(teachers==null || (course.isEmpty() && teacher.isEmpty()) ? n : new JSONArray().put(n).put(teachers));
            }
        } else {
            boolean schedule=name.equals("get_schedule");
            String from=args.optString("date",""),until=args.optString("until",from);
            String period=args.optString("period",""),kind=args.optString("kind","");
            check(period.matches("|morning|afternoon|evening") && kind.matches("|course|lab|exam"));
            if (schedule || !from.isEmpty()) {
                long span=day(until)-day(from);
                check(span>=0 && span<=30L*86400000);
            } else if(!until.isEmpty()) day(until);
            JSONArray entries=info.getJSONArray(schedule?"schedule":"history");
            for(int i=0;i<entries.length();i++) {
                JSONArray row=entries.getJSONArray(i);
                String d=row.getString(schedule?0:3).split(" ")[0];
                if ((!course.isEmpty() && !course.equals(row.getString(schedule?3:0))) ||
                    d.compareTo(from)<0 || (!until.isEmpty() && (d.isEmpty() || d.compareTo(until)>0))) continue;
                if (schedule) {
                    int start=row.getInt(1);
                    if ((!kind.isEmpty() && !kind.equals(row.getString(4))) ||
                        (!period.isEmpty() && !period.equals(start<=4?"morning":start<=8?"afternoon":"evening"))) continue;
                }
                if(out.length()==8) {out.put("仅列前8条，请缩小范围"); break;}
                out.put(row);
            }
        }
        String result=PhoneModel.clean(out.toString());
        return result.length()>2200?"结果过长，请缩小范围":result;
    }
}
