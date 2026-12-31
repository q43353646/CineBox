package com.q43353646.cinebox;

import android.os.Bundle;
import android.webkit.WebSettings;
import com.getcapacitor.BridgeActivity;
import com.q43353646.cinebox.player.NativePlayerActivity;
import com.q43353646.cinebox.plugins.CineDownloadPlugin;
import com.q43353646.cinebox.plugins.CineHttpPlugin;
import com.q43353646.cinebox.plugins.CinePlayerPlugin;
import com.q43353646.cinebox.plugins.CineProxyPlugin;
import com.q43353646.cinebox.plugins.CineSnifferPlugin;
import com.q43353646.cinebox.plugins.CineUpdaterPlugin;
import com.q43353646.cinebox.plugins.CineWebBypassPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CineHttpPlugin.class);
        registerPlugin(CineProxyPlugin.class);
        registerPlugin(CineSnifferPlugin.class);
        registerPlugin(CineUpdaterPlugin.class);
        registerPlugin(CinePlayerPlugin.class);
        registerPlugin(CineWebBypassPlugin.class);
        registerPlugin(CineDownloadPlugin.class);
        super.onCreate(savedInstanceState);

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebSettings settings = getBridge().getWebView().getSettings();
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        // 只要用户回到主程序非视频页面，立刻停播并销毁任何残留的后台/小窗播放器实例，杜绝幽灵出声
        NativePlayerActivity.stopAndFinishIfRunning();
    }
}
