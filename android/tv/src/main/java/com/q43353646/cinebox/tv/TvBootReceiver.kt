package com.q43353646.cinebox.tv

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class TvBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action == Intent.ACTION_BOOT_COMPLETED ||
            action == "android.intent.action.QUICKBOOT_POWERON" ||
            action == "com.htc.intent.action.QUICKBOOT_POWERON"
        ) {
            if (TvPrefs.isAutoStartEnabled(context)) {
                TvReceiverService.start(context)
            }
        }
    }
}
