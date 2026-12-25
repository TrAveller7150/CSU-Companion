package cn.edu.csu.companion;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NoticePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
