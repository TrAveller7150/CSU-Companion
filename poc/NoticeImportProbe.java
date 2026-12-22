import com.google.gson.Gson;
import java.io.*;
import java.util.*;

// JVM interoperability probe for Android's future JSON reader.
public class NoticeImportProbe {
    static class Message {
        String id, text;
        long sentAt;
    }

    static class Bundle {
        int version;
        String platform, accountAlias, groupAlias, coverage;
        long start, endExclusive, exportedAt;
        Message[] messages;
    }

    static int read(InputStream input, Map<String, Message> seen) throws IOException {
        Bundle b = new Gson().fromJson(new InputStreamReader(input, "UTF-8"), Bundle.class);
        if (b == null || b.version != 1 || b.start >= b.endExclusive || b.messages == null ||
            !("qq".equals(b.platform) || "wechat".equals(b.platform))) {
            throw new IOException("Invalid package");
        }
        Map<String, Message> pending = new HashMap<>();
        for (Message m : b.messages) {
            if (m == null || m.id == null || !m.id.matches("[0-9a-f]{64}") ||
                m.sentAt < b.start || m.sentAt >= b.endExclusive || m.text == null || m.text.trim().isEmpty()) {
                throw new IOException("Invalid message");
            }
            Message old = seen.containsKey(m.id) ? seen.get(m.id) : pending.get(m.id);
            if (old == null) pending.put(m.id, m);
            else if (old.sentAt != m.sentAt || !old.text.equals(m.text)) throw new IOException("Conflict");
        }
        seen.putAll(pending);
        return pending.size();
    }

    public static void main(String[] args) throws IOException {
        Map<String, Message> seen = new HashMap<>();
        for (String path : args) {
            try (InputStream input = new FileInputStream(path)) {
                System.out.println("added=" + read(input, seen) + " total=" + seen.size());
            }
        }
    }
}
