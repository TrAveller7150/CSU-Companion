package cn.edu.csu.companion;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Process;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class ExampleInstrumentedTest {

    @Test
    public void useAppContext() {
        Context appContext = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("cn.edu.csu.companion", appContext.getPackageName());
    }

    @Test
    public void noInternetPermission() throws Exception {
        Context appContext = InstrumentationRegistry.getInstrumentation().getTargetContext();
        PackageInfo info = appContext.getPackageManager().getPackageInfo(
            appContext.getPackageName(), PackageManager.GET_PERMISSIONS);
        if (info.requestedPermissions != null) {
            for (String permission : info.requestedPermissions) {
                assertNotEquals("INTERNET permission must not be requested",
                    android.Manifest.permission.INTERNET, permission);
            }
        }
        assertEquals(PackageManager.PERMISSION_DENIED,
            appContext.checkPermission(android.Manifest.permission.INTERNET,
                Process.myPid(), Process.myUid()));
    }

    @Test
    public void backupDisabled() throws Exception {
        Context appContext = InstrumentationRegistry.getInstrumentation().getTargetContext();
        ApplicationInfo appInfo = appContext.getPackageManager().getApplicationInfo(
            appContext.getPackageName(), 0);
        assertEquals("Backup must be disabled",
            0, appInfo.flags & ApplicationInfo.FLAG_ALLOW_BACKUP);
    }
}
