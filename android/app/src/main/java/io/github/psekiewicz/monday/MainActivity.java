package io.github.psekiewicz.monday;

import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MondayNativePlugin.class); // mowa: rozpoznawanie + synteza (patrz MondayNativePlugin)
        super.onCreate(savedInstanceState);
        // Ekran nie gaśnie, póki Monday jest otwarty (odpowiednik wakeLock ze strony).
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
}
