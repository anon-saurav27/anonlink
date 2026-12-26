package com.anonlink.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.view.ViewGroup
import android.webkit.DownloadListener
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : ComponentActivity() {
    private var webViewRef: WebView? = null
    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private var pendingFolderBaseUrl: String = "http://127.0.0.1:${AnonLinkServerService.SERVER_PORT}"
    private var pendingFolderDeviceName: String = Build.MODEL ?: "Android Phone"
    private var pendingFolderToken: String = ""

    private val currentTargetUrl = mutableStateOf("http://127.0.0.1:${AnonLinkServerService.SERVER_PORT}")
    private val discoveredHosts = mutableStateOf<List<LanDiscovery.DiscoveredHost>>(emptyList())
    private val isScanning = mutableStateOf(false)
    private val loadError = mutableStateOf<String?>(null)
    private val pageLoaded = mutableStateOf(false)
    private val openSwitcherTrigger = mutableStateOf(0)

    private val notifPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = fileUploadCallback
        fileUploadCallback = null
        if (cb == null) return@registerForActivityResult
        val data = result.data
        if (result.resultCode != RESULT_OK || data == null) {
            cb.onReceiveValue(null)
            return@registerForActivityResult
        }
        val uris = mutableListOf<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { uris.add(it) }
        } else {
            data.data?.let { uris.add(it) }
        }
        cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    private val folderPickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocumentTree()
    ) { treeUri ->
        if (treeUri != null) {
            uploadDocumentTree(treeUri, pendingFolderBaseUrl, pendingFolderDeviceName, pendingFolderToken)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        WebView.setWebContentsDebuggingEnabled(true)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }

        AnonLinkServerService.start(this)

        val prefs = getSharedPreferences("anonlink", Context.MODE_PRIVATE)
        currentTargetUrl.value = prefs.getString("target_url", null) ?: "http://127.0.0.1:${AnonLinkServerService.SERVER_PORT}"
        handleShareIntent(intent)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = webViewRef
                if (wv != null && wv.canGoBack()) wv.goBack()
                else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        setContent {
            val isDark = isSystemInDarkTheme()
            val scheme = if (isDark) {
                darkColorScheme(
                    primary = Color(0xFF4F85FF),
                    background = Color(0xFF0F1216),
                    surface = Color(0xFF171B22),
                    onSurface = Color(0xFFEEF2F7)
                )
            } else {
                lightColorScheme(
                    primary = Color(0xFF1E5EFF),
                    background = Color(0xFFF3F5F8),
                    surface = Color(0xFFFFFFFF),
                    onSurface = Color(0xFF11161E)
                )
            }
            MaterialTheme(colorScheme = scheme) {
                AnonLinkShell()
            }
        }
    }

    private fun normalizeHostInput(raw: String): String {
        val trimmed = raw.trim().trimEnd('/')
        if (trimmed.isEmpty()) return ""
        val withProto = if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) trimmed else "http://$trimmed"
        val hostPart = withProto.removePrefix("http://").removePrefix("https://")
        return if (!hostPart.contains(':') && !hostPart.contains('/')) "$withProto:8787" else withProto
    }

    private fun switchHostUrl(url: String) {
        val clean = normalizeHostInput(url)
        if (clean.isEmpty()) return
        loadError.value = null
        pageLoaded.value = false
        currentTargetUrl.value = clean
        getSharedPreferences("anonlink", Context.MODE_PRIVATE).edit().putString("target_url", clean).apply()
        webViewRef?.loadUrl(clean)
    }

    private fun retryLoad() {
        loadError.value = null
        pageLoaded.value = false
        val url = currentTargetUrl.value
        val isLocal = url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")
        if (isLocal && !AnonLinkServerService.state.value.isRunning) {
            AnonLinkServerService.start(this)
        } else {
            webViewRef?.loadUrl(url)
        }
    }

    private fun scanLan() {
        if (isScanning.value) return
        isScanning.value = true
        ioExecutor.execute {
            val list = LanDiscovery.discoverHosts(1200)
            runOnUiThread {
                discoveredHosts.value = list
                isScanning.value = false
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Composable
    private fun AnonLinkShell() {
        val serverState by AnonLinkServerService.state.collectAsState()
        val targetUrl by currentTargetUrl
        val hosts by discoveredHosts
        val scanning by isScanning
        val errMsg by loadError
        val loaded by pageLoaded
        val switcherTick by openSwitcherTrigger
        var showSheet by remember { mutableStateOf(false) }

        val isLocal = targetUrl.startsWith("http://127.0.0.1") || targetUrl.startsWith("http://localhost")
        val badgeText = if (isLocal) "SERVER" else "CLIENT"
        val badgeBg = if (isLocal) Color(0xFF0E8A56).copy(alpha = 0.16f) else Color(0xFF1E5EFF).copy(alpha = 0.15f)
        val badgeFg = if (isLocal) Color(0xFF0E8A56) else Color(0xFF1E5EFF)
        val barLabel = if (isLocal) {
            when {
                serverState.isRunning -> "This Phone • ${serverState.primaryUrl.removePrefix("http://")}"
                serverState.isStarting -> "Starting local server…"
                else -> "This Phone • Server stopped"
            }
        } else {
            targetUrl.removePrefix("http://").removePrefix("https://")
        }

        LaunchedEffect(switcherTick) {
            if (switcherTick > 0) {
                showSheet = true
                scanLan()
            }
        }

        // Wait until the local server has finished binding port 8787 before loading localhost
        LaunchedEffect(targetUrl, serverState.isRunning) {
            val wv = webViewRef ?: return@LaunchedEffect
            if (!isLocal || serverState.isRunning) {
                loadError.value = null
                wv.loadUrl(targetUrl)
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.surface)
                .statusBarsPadding()
                .navigationBarsPadding()
                .imePadding()
        ) {
            // Compact native Server/Client switcher bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp)
                    .clickable {
                        showSheet = true
                        scanLan()
                    }
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(if (serverState.isRunning || !isLocal) Color(0xFF0E8A56) else Color(0xFF8B95A5))
                    )
                    Spacer(Modifier.width(7.dp))
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(badgeBg)
                            .padding(horizontal = 7.dp, vertical = 2.dp)
                    ) {
                        Text(badgeText, fontSize = 10.sp, fontWeight = FontWeight.Bold, color = badgeFg)
                    }
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = barLabel,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Text(
                    text = "Switch",
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(start = 8.dp)
                )
            }
            HorizontalDivider(thickness = 1.dp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))

            // Main WebView Container with explicit weight(1f) so it ALWAYS gets full remaining screen height
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.background)
            ) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        WebView(ctx).apply {
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                            )
                            setBackgroundColor(android.graphics.Color.TRANSPARENT)
                            webViewRef = this
                            settings.javaScriptEnabled = true
                            settings.domStorageEnabled = true
                            settings.allowFileAccess = true
                            settings.allowContentAccess = true
                            settings.mediaPlaybackRequiresUserGesture = false
                            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                            settings.cacheMode = WebSettings.LOAD_DEFAULT
                            settings.useWideViewPort = true
                            settings.loadWithOverviewMode = true
                            addJavascriptInterface(AndroidBridge(), "AnonLinkAndroid")

                            webViewClient = object : WebViewClient() {
                                override fun onPageFinished(view: WebView?, url: String?) {
                                    super.onPageFinished(view, url)
                                    if (loadError.value == null) {
                                        pageLoaded.value = true
                                    }
                                }

                                override fun onReceivedError(
                                    view: WebView?,
                                    request: WebResourceRequest?,
                                    error: WebResourceError?
                                ) {
                                    super.onReceivedError(view, request, error)
                                    if (request?.isForMainFrame == true) {
                                        val desc = error?.description?.toString() ?: "Unable to connect"
                                        loadError.value = desc
                                        pageLoaded.value = false
                                    }
                                }
                            }

                            webChromeClient = object : WebChromeClient() {
                                override fun onShowFileChooser(
                                    view: WebView?,
                                    callback: ValueCallback<Array<Uri>>?,
                                    params: FileChooserParams?
                                ): Boolean {
                                    fileUploadCallback?.onReceiveValue(null)
                                    fileUploadCallback = callback
                                    val acceptTypes = params?.acceptTypes?.filter { it.isNotBlank() }.orEmpty()
                                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                                        addCategory(Intent.CATEGORY_OPENABLE)
                                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                                        type = if (acceptTypes.size == 1) acceptTypes[0] else "*/*"
                                        if (acceptTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                                    }
                                    return try {
                                        fileChooserLauncher.launch(intent)
                                        true
                                    } catch (_: Exception) {
                                        fileUploadCallback = null
                                        false
                                    }
                                }
                            }

                            setDownloadListener(DownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
                                try {
                                    val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
                                    val req = DownloadManager.Request(Uri.parse(url)).apply {
                                        setMimeType(mimeType)
                                        addRequestHeader("User-Agent", userAgent)
                                        setTitle(fileName)
                                        setDescription("Downloading via AnonLink")
                                        setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                                        setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                                    }
                                    (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
                                    Toast.makeText(ctx, "Downloading $fileName", Toast.LENGTH_SHORT).show()
                                } catch (e: Exception) {
                                    Toast.makeText(ctx, "Download failed: ${e.message}", Toast.LENGTH_SHORT).show()
                                }
                            })

                            if (!isLocal || serverState.isRunning) {
                                loadUrl(targetUrl)
                            }
                        }
                    }
                )

                // Clean Loading State (before WebView paints or while local server binds)
                if (!loaded && errMsg == null && serverState.error == null) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(MaterialTheme.colorScheme.background)
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        CircularProgressIndicator(
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(38.dp),
                            strokeWidth = 3.dp
                        )
                        Spacer(Modifier.height(14.dp))
                        Text(
                            text = if (isLocal) "Starting AnonLink on this phone…" else "Connecting to ${targetUrl.removePrefix("http://")}…",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            textAlign = TextAlign.Center
                        )
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = "Make sure both devices are on the same Wi-Fi when joining a PC server.",
                            fontSize = 12.5.sp,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.65f),
                            textAlign = TextAlign.Center
                        )
                    }
                }

                // Clean Error Fallback Overlay (never leave a blank screen!)
                val shownError = errMsg ?: if (isLocal) serverState.error else null
                if (shownError != null) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(MaterialTheme.colorScheme.background)
                            .padding(28.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        Text(
                            text = if (isLocal) "Local server didn't start" else "Can't reach server",
                            fontSize = 18.sp,
                            fontWeight = FontWeight.Bold,
                            textAlign = TextAlign.Center
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = shownError,
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
                            textAlign = TextAlign.Center
                        )
                        Spacer(Modifier.height(18.dp))
                        Button(onClick = { retryLoad() }, modifier = Modifier.fillMaxWidth(0.75f)) {
                            Text("Retry")
                        }
                        Spacer(Modifier.height(8.dp))
                        OutlinedButton(
                            onClick = { showSheet = true; scanLan() },
                            modifier = Modifier.fillMaxWidth(0.75f)
                        ) {
                            Text("Switch / Find Wi-Fi Server")
                        }
                        if (!isLocal) {
                            Spacer(Modifier.height(8.dp))
                            TextButton(onClick = {
                                AnonLinkServerService.start(this@MainActivity)
                                switchHostUrl("http://127.0.0.1:${AnonLinkServerService.SERVER_PORT}")
                            }) {
                                Text("Use this phone as server")
                            }
                        }
                    }
                }
            }
        }

        if (showSheet) {
            var customUrl by remember { mutableStateOf(if (isLocal) "" else targetUrl.removePrefix("http://")) }
            AlertDialog(
                onDismissRequest = { showSheet = false },
                title = { Text("Join Server or Host") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Servers on Wi-Fi", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                            TextButton(onClick = { scanLan() }) { Text(if (scanning) "Scanning…" else "Scan") }
                        }

                        if (hosts.isEmpty()) {
                            Text(
                                text = if (scanning) "Searching your Wi-Fi for AnonLink servers…" else "No remote servers found yet. Enter your PC IP below (e.g. 192.168.1.68).",
                                fontSize = 12.sp,
                                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.65f)
                            )
                        } else {
                            hosts.forEach { host ->
                                Surface(
                                    shape = RoundedCornerShape(10.dp),
                                    color = MaterialTheme.colorScheme.primary.copy(alpha = 0.08f),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            switchHostUrl(host.primaryUrl)
                                            showSheet = false
                                        }
                                ) {
                                    Row(
                                        modifier = Modifier.padding(11.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(host.groupName, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                                            Text(
                                                "${host.name} • ${host.serverIp}:${host.port}",
                                                fontSize = 11.5.sp,
                                                color = MaterialTheme.colorScheme.primary
                                            )
                                        }
                                        Text(
                                            if (host.passwordRequired) "Locked" else "Open",
                                            fontSize = 11.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f)
                                        )
                                    }
                                }
                            }
                        }

                        OutlinedTextField(
                            value = customUrl,
                            onValueChange = { customUrl = it },
                            label = { Text("Server IP or URL") },
                            placeholder = { Text("192.168.1.68") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )

                        HorizontalDivider()

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Host as Server (This Phone)", fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp)
                                Text(
                                    text = if (serverState.isRunning) serverState.primaryUrl else (serverState.error ?: "Server stopped"),
                                    fontSize = 11.5.sp,
                                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.65f)
                                )
                            }
                            Switch(
                                checked = serverState.isRunning,
                                onCheckedChange = { checked ->
                                    if (checked) AnonLinkServerService.start(this@MainActivity)
                                    else AnonLinkServerService.stop(this@MainActivity)
                                }
                            )
                        }

                        if (serverState.isRunning) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(onClick = {
                                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                    cm.setPrimaryClip(ClipData.newPlainText("AnonLink Server", serverState.primaryUrl))
                                    Toast.makeText(this@MainActivity, "Copied server link", Toast.LENGTH_SHORT).show()
                                }) { Text("Copy link") }
                                OutlinedButton(onClick = {
                                    switchHostUrl("http://127.0.0.1:${AnonLinkServerService.SERVER_PORT}")
                                    showSheet = false
                                }) { Text("Open my server") }
                            }
                        }
                    }
                },
                confirmButton = {
                    Button(
                        enabled = customUrl.isNotBlank(),
                        onClick = {
                            switchHostUrl(customUrl)
                            showSheet = false
                        }
                    ) { Text("Join Server") }
                },
                dismissButton = {
                    TextButton(onClick = { showSheet = false }) { Text("Close") }
                }
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareIntent(intent)
    }

    @Suppress("DEPRECATION")
    private fun handleShareIntent(incoming: Intent?) {
        if (incoming == null) return
        val action = incoming.action ?: return
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return

        val prefs = getSharedPreferences("anonlink", Context.MODE_PRIVATE)
        val baseUrl = currentTargetUrl.value.trimEnd('/')
        val token = prefs.getString("token_$baseUrl", "") ?: ""
        val deviceName = prefs.getString("device_name", null) ?: (Build.MODEL ?: "Android Phone")

        val sharedUris = mutableListOf<Uri>()
        if (action == Intent.ACTION_SEND) {
            val streamUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                incoming.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                incoming.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            if (streamUri != null) sharedUris.add(streamUri)
        } else {
            val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                incoming.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                incoming.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
            }
            if (list != null) sharedUris.addAll(list)
        }

        val sharedText = incoming.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
        incoming.action = null // prevent duplicate upload on rotation

        if (sharedUris.isEmpty() && sharedText.isEmpty()) return

        ioExecutor.execute {
            try {
                // If targeting local phone server, wait up to 5s for it to finish booting
                if (baseUrl.startsWith("http://127.0.0.1") || baseUrl.startsWith("http://localhost")) {
                    val deadline = System.currentTimeMillis() + 5000L
                    while (!AnonLinkServerService.state.value.isRunning && System.currentTimeMillis() < deadline) {
                        Thread.sleep(150)
                    }
                }

                if (sharedText.isNotEmpty() && sharedUris.isEmpty()) {
                    postJson(
                        "$baseUrl/api/chat",
                        JSONObject().put("kind", "chat").put("text", sharedText).put("deviceName", deviceName),
                        token
                    )
                    notifyWeb("Shared text sent to AnonLink")
                    return@execute
                }

                if (sharedText.isNotEmpty()) {
                    postJson(
                        "$baseUrl/api/chat",
                        JSONObject().put("kind", "chat").put("text", sharedText).put("deviceName", deviceName),
                        token
                    )
                }

                runOnUiThread {
                    Toast.makeText(this, "Sharing ${sharedUris.size} ${if (sharedUris.size == 1) "file" else "files"} to AnonLink…", Toast.LENGTH_SHORT).show()
                }
                val chunkBuf = ByteArray(8 * 1024 * 1024)
                for (uri in sharedUris) {
                    uploadSharedUri(uri, baseUrl, deviceName, token, chunkBuf)
                }
                notifyWeb("Shared ${sharedUris.size} ${if (sharedUris.size == 1) "file" else "files"}!")
            } catch (e: Exception) {
                notifyWeb("Share failed: ${e.message}")
            }
        }
    }

    private fun uploadSharedUri(uri: Uri, baseUrl: String, deviceName: String, token: String, chunkBuf: ByteArray) {
        var name = "shared-file"
        var size = 0L
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val nIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sIdx = c.getColumnIndex(OpenableColumns.SIZE)
                if (nIdx >= 0 && !c.isNull(nIdx)) name = c.getString(nIdx)
                if (sIdx >= 0 && !c.isNull(sIdx)) size = c.getLong(sIdx)
            }
        }
        val mime = contentResolver.getType(uri) ?: "application/octet-stream"
        val fp = if (size > 0L) "$name:$size:share" else ""
        val init = postJson(
            "$baseUrl/api/upload/init",
            JSONObject()
                .put("fileName", name)
                .put("fileSize", size)
                .put("mimeType", mime)
                .put("deviceName", deviceName)
                .put("fingerprint", fp),
            token
        )
        val uploadId = init.getString("uploadId")
        val resumedFrom = if (init.optBoolean("resumed", false)) init.optLong("receivedBytes", 0L) else 0L
        var offset = 0L
        contentResolver.openInputStream(uri)?.use { ins ->
            if (resumedFrom > 0L) {
                var toSkip = resumedFrom
                while (toSkip > 0L) {
                    val skipped = ins.skip(toSkip)
                    if (skipped <= 0L) break
                    toSkip -= skipped
                }
                offset = resumedFrom
            }
            var wroteAny = offset > 0L
            while (true) {
                val read = ins.read(chunkBuf)
                if (read <= 0) break
                putChunkBytes("$baseUrl/api/upload/chunk/$uploadId?offset=$offset", chunkBuf, read, token)
                offset += read
                wroteAny = true
            }
            if (!wroteAny) {
                putChunkBytes("$baseUrl/api/upload/chunk/$uploadId?offset=0", ByteArray(0), 0, token)
            }
        }
        postJson("$baseUrl/api/upload/complete/$uploadId", JSONObject(), token)
    }

    inner class AndroidBridge {
        @JavascriptInterface
        fun pickFolder(baseUrl: String, deviceName: String, token: String) {
            pendingFolderBaseUrl = baseUrl.ifBlank { currentTargetUrl.value }.trimEnd('/')
            pendingFolderDeviceName = deviceName.ifBlank { Build.MODEL ?: "Android Phone" }
            pendingFolderToken = token
            runOnUiThread { folderPickerLauncher.launch(null) }
        }

        @JavascriptInterface
        fun openServerSwitcher() {
            runOnUiThread { openSwitcherTrigger.value = openSwitcherTrigger.value + 1 }
        }

        @JavascriptInterface
        fun syncSession(baseUrl: String, token: String, deviceName: String) {
            val cleanBase = baseUrl.trimEnd('/')
            val prefs = getSharedPreferences("anonlink", Context.MODE_PRIVATE).edit()
            if (cleanBase.isNotEmpty()) prefs.putString("token_$cleanBase", token)
            if (deviceName.isNotBlank()) prefs.putString("device_name", deviceName)
            prefs.apply()
        }

        @JavascriptInterface
        fun readClipboard(): String {
            return try {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                val clip = cm.primaryClip
                if (clip != null && clip.itemCount > 0) clip.getItemAt(0).coerceToText(this@MainActivity)?.toString().orEmpty()
                else ""
            } catch (_: Exception) {
                ""
            }
        }
    }

    private data class TreeFile(val docUri: Uri, val relativePath: String, val size: Long, val mimeType: String)

    private fun uploadDocumentTree(treeUri: Uri, baseUrl: String, deviceName: String, token: String) {
        ioExecutor.execute {
            try {
                val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
                val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)
                var folderName = "Folder"
                contentResolver.query(rootDocUri, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) folderName = c.getString(0) ?: "Folder"
                }

                val files = mutableListOf<TreeFile>()
                walkTree(treeUri, rootDocId, "", files)
                if (files.isEmpty()) { notifyWeb("Selected folder is empty"); return@execute }

                val totalSize = files.sumOf { it.size }
                val fInit = postJson(
                    "$baseUrl/api/folders/init",
                    JSONObject().put("folderName", folderName).put("totalFiles", files.size).put("totalSize", totalSize).put("deviceName", deviceName),
                    token
                )
                val folderId = fInit.getString("folderId")
                runOnUiThread { Toast.makeText(this, "Uploading \"$folderName\" (${files.size} files)…", Toast.LENGTH_SHORT).show() }

                val chunkBuf = ByteArray(8 * 1024 * 1024)
                for (tf in files) {
                    val fileName = tf.relativePath.substringAfterLast('/')
                    val uInit = postJson(
                        "$baseUrl/api/upload/init",
                        JSONObject().put("fileName", fileName).put("fileSize", tf.size).put("mimeType", tf.mimeType).put("relativePath", tf.relativePath).put("folderId", folderId).put("deviceName", deviceName),
                        token
                    )
                    val uploadId = uInit.getString("uploadId")
                    var offset = 0L
                    contentResolver.openInputStream(tf.docUri)?.use { ins ->
                        if (tf.size == 0L) {
                            putChunkBytes("$baseUrl/api/upload/chunk/$uploadId?offset=0", ByteArray(0), 0, token)
                        } else {
                            while (true) {
                                val read = ins.read(chunkBuf)
                                if (read <= 0) break
                                putChunkBytes("$baseUrl/api/upload/chunk/$uploadId?offset=$offset", chunkBuf, read, token)
                                offset += read
                            }
                        }
                    }
                    postJson("$baseUrl/api/upload/complete/$uploadId", JSONObject(), token)
                }

                postJson("$baseUrl/api/folders/complete/$folderId", JSONObject(), token)
                notifyWeb("Folder \"$folderName\" sent (${files.size} files)")
            } catch (e: Exception) {
                notifyWeb("Folder upload failed: ${e.message}")
            }
        }
    }

    private fun walkTree(treeUri: Uri, parentDocId: String, prefix: String, out: MutableList<TreeFile>) {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE
        )
        contentResolver.query(childrenUri, projection, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                val docId = c.getString(0) ?: continue
                val name = c.getString(1) ?: "file"
                val mime = c.getString(2) ?: "application/octet-stream"
                val size = if (c.isNull(3)) 0L else c.getLong(3)
                val rel = if (prefix.isEmpty()) name else "$prefix/$name"
                if (mime == DocumentsContract.Document.MIME_TYPE_DIR) walkTree(treeUri, docId, rel, out)
                else out.add(TreeFile(DocumentsContract.buildDocumentUriUsingTree(treeUri, docId), rel, size, mime))
            }
        }
    }

    private fun postJson(urlStr: String, body: JSONObject, token: String): JSONObject {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            if (token.isNotEmpty()) setRequestProperty("X-AnonLink-Token", token)
        }
        conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader()?.readText().orEmpty()
        conn.disconnect()
        if (code !in 200..299) throw RuntimeException("HTTP $code: $text")
        return if (text.isBlank()) JSONObject() else JSONObject(text)
    }

    private fun putChunkBytes(urlStr: String, buf: ByteArray, len: Int, token: String) {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "PUT"
            doOutput = true
            setFixedLengthStreamingMode(len)
            setRequestProperty("Content-Type", "application/octet-stream")
            if (token.isNotEmpty()) setRequestProperty("X-AnonLink-Token", token)
        }
        BufferedOutputStream(conn.outputStream, 65536).use { out ->
            if (len > 0) out.write(buf, 0, len)
            out.flush()
        }
        val code = conn.responseCode
        conn.inputStream.close()
        conn.disconnect()
        if (code !in 200..299) throw RuntimeException("Chunk upload HTTP $code")
    }

    private fun notifyWeb(msg: String) {
        val safe = msg.replace("'", "\\'").replace("\n", " ")
        runOnUiThread { webViewRef?.evaluateJavascript("window.__anonlinkRefresh && window.__anonlinkRefresh('$safe')", null) }
    }

    override fun onDestroy() {
        ioExecutor.shutdownNow()
        super.onDestroy()
    }
}
