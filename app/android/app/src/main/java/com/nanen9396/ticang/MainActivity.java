package com.nanen9396.ticang;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle state) {
        registerPlugin(SolveCheck.class);
        super.onCreate(state);
    }
}
