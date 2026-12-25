package cn.edu.csu.companion;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.pm.ApplicationInfo;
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
    public void internetForModelRequiresTls() {
        Context c = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals(PackageManager.PERMISSION_GRANTED, c.checkPermission(android.Manifest.permission.INTERNET,
            Process.myPid(), Process.myUid()));
        assertFalse(android.security.NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted());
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
