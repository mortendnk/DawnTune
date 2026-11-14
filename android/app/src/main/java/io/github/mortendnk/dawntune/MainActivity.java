package io.github.mortendnk.dawntune;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import io.github.mortendnk.dawntune.usb.UsbHidPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(UsbHidPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
