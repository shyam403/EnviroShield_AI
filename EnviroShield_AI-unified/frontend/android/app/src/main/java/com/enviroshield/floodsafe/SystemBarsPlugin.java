package com.enviroshield.floodsafe;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Lets the web layer tell Android whether the status and navigation bar icons
 * should be light (dark UI) or dark (light UI).
 *
 * The app is edge-to-edge, so the bars are transparent and their icon colour is
 * the only thing that has to follow the selected theme.
 */
@CapacitorPlugin(name = "SystemBars")
public class SystemBarsPlugin extends Plugin {

    @PluginMethod
    public void setAppearance(PluginCall call) {
        Boolean dark = call.getBoolean("dark", Boolean.FALSE);
        final boolean lightIcons = Boolean.TRUE.equals(dark);

        getActivity().runOnUiThread(() -> {
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
                    getActivity().getWindow(),
                    getActivity().getWindow().getDecorView());
            controller.setAppearanceLightStatusBars(!lightIcons);
            controller.setAppearanceLightNavigationBars(!lightIcons);

            JSObject result = new JSObject();
            result.put("dark", lightIcons);
            call.resolve(result);
        });
    }
}
