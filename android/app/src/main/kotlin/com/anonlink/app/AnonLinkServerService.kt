package com.anonlink.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.util.concurrent.atomic.AtomicBoolean

class AnonLinkServerService : Service() {
    @Volatile private var server: LocalHttpServer? = null
    @Volatile private var stopBeacon: (() -> Unit)? = null
    @Volatile private var wifiLock: WifiManager.WifiLock? = null
    private val starting = AtomicBoolean(false)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopServer()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        // Immediately enter foreground on the main thread before any I/O
        val startingNotif = buildNotification("Starting AnonLink server…")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, startingNotif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIF_ID, startingNotif)
        }

        if (server != null) {
            val primaryUrl = LanDiscovery.getPrimaryUrl(SERVER_PORT)
            _state.value = ServerState(isRunning = true, isStarting = false, primaryUrl = primaryUrl, port = SERVER_PORT, error = null)
            updateNotification("Open $primaryUrl on other devices")
            return START_STICKY
        }

        if (starting.compareAndSet(false, true)) {
            _state.value = _state.value.copy(isStarting = true, error = null)
            Thread({
                try {
                    try {
                        val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                        @Suppress("DEPRECATION")
                        wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "AnonLink::LanLock").apply {
                            setReferenceCounted(false)
                            acquire()
                        }
                    } catch (_: Exception) {}

                    val srv = LocalHttpServer(applicationContext, SERVER_PORT)
                    srv.start()
                    server = srv
                    stopBeacon = LanDiscovery.startBeacon { srv.getInfoJson() }

                    val primaryUrl = LanDiscovery.getPrimaryUrl(SERVER_PORT)
                    _state.value = ServerState(
                        isRunning = true,
                        isStarting = false,
                        primaryUrl = primaryUrl,
                        port = SERVER_PORT,
                        error = null
                    )
                    updateNotification("Open $primaryUrl on other devices")
                } catch (e: Exception) {
                    _state.value = ServerState(
                        isRunning = false,
                        isStarting = false,
                        primaryUrl = "",
                        port = SERVER_PORT,
                        error = e.message ?: "Failed to start local server on port $SERVER_PORT"
                    )
                    updateNotification("Server failed to start: ${e.message ?: "error"}")
                } finally {
                    starting.set(false)
                }
            }, "AnonLink-Server-Boot").start()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        stopServer()
        super.onDestroy()
    }

    private fun stopServer() {
        try { stopBeacon?.invoke() } catch (_: Exception) {}
        stopBeacon = null
        try { server?.stop() } catch (_: Exception) {}
        server = null
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {}
        wifiLock = null
        starting.set(false)
        _state.value = ServerState(isRunning = false, isStarting = false, primaryUrl = "", port = SERVER_PORT, error = null)
    }

    private fun createChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "AnonLink LAN Host",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Keeps AnonLink accessible from other devices on your Wi-Fi"
        }
        nm.createNotificationChannel(channel)
    }

    private fun updateNotification(text: String) {
        try {
            val nm = getSystemService(NotificationManager::class.java)
            nm.notify(NOTIF_ID, buildNotification(text))
        } catch (_: Exception) {}
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
        val openPending = PendingIntent.getActivity(
            this, 0, openIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = Intent(this, AnonLinkServerService::class.java).apply { action = ACTION_STOP }
        val stopPending = PendingIntent.getService(
            this, 1, stopIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setContentTitle("AnonLink LAN Server")
            .setContentText(text)
            .setContentIntent(openPending)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Stop", stopPending).build())
            .build()
    }

    data class ServerState(
        val isRunning: Boolean = false,
        val isStarting: Boolean = false,
        val primaryUrl: String = "",
        val port: Int = SERVER_PORT,
        val error: String? = null
    )

    companion object {
        const val SERVER_PORT = 8787
        const val ACTION_STOP = "com.anonlink.app.STOP_SERVER"
        private const val CHANNEL_ID = "anonlink_lan_host"
        private const val NOTIF_ID = 8787

        private val _state = MutableStateFlow(ServerState())
        val state: StateFlow<ServerState> = _state

        fun start(context: Context) {
            val intent = Intent(context, AnonLinkServerService::class.java)
            context.startForegroundService(intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, AnonLinkServerService::class.java).apply { action = ACTION_STOP }
            context.startService(intent)
        }
    }
}
