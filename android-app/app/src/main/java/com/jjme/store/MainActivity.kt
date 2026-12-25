package com.jjme.store

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Bundle
import android.view.View
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.RenderProcessGoneDetail
import android.widget.ProgressBar
import android.widget.LinearLayout
import android.widget.TextView
import android.graphics.Color
import android.content.Intent
import android.content.ActivityNotFoundException
import android.net.Uri

class MainActivity : Activity() {
    private lateinit var root: LinearLayout
    private lateinit var webView: WebView
    private lateinit var loadingBar: ProgressBar
    private lateinit var status: TextView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.rgb(23, 32, 51)
        window.navigationBarColor = Color.rgb(16, 24, 39)

        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
        }
        loadingBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            visibility = View.VISIBLE
        }
        status = TextView(this).apply {
            text = "Connecting to JJME…"
            textSize = 14f
            setTextColor(Color.DKGRAY)
            setPadding(20, 16, 20, 16)
            visibility = View.GONE
        }
        root.addView(loadingBar, LinearLayout.LayoutParams(-1, 6))
        root.addView(status, LinearLayout.LayoutParams(-1, -2))
        setContentView(root)

        try {
            createAndLoadWebView(savedInstanceState)
        } catch (e: Exception) {
            showProblem("JJME couldn't start. Please close and reopen the app.")
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createAndLoadWebView(state: Bundle? = null) {
        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.loadsImagesAutomatically = true
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.setSupportMultipleWindows(false)
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val uri = request.url
                    val host = uri.host ?: return true
                    if (host == "jjme.onrender.com" || host.endsWith(".onrender.com")) return false
                    if (uri.scheme == "https" || uri.scheme == "mailto" || uri.scheme == "tel") {
                        return try {
                            startActivity(Intent(Intent.ACTION_VIEW, uri))
                            true
                        } catch (_: ActivityNotFoundException) {
                            showProblem("No app is available to open this link.")
                            true
                        }
                    }
                    return true
                }

                override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                    this@MainActivity.loadingBar.setVisibility(View.VISIBLE)
                    this@MainActivity.status.setVisibility(View.GONE)
                }

                override fun onPageFinished(view: WebView, url: String) {
                    this@MainActivity.loadingBar.setVisibility(View.GONE)
                    this@MainActivity.status.setVisibility(View.GONE)
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                    if (request.isForMainFrame) {
                        this@MainActivity.loadingBar.setVisibility(View.GONE)
                        showProblem("Connection problem. Check your internet, then tap Reload.")
                    }
                }

                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    val old = webView
                    if (old.parent === root) root.removeView(old)
                    old.destroy()
                    try {
                        createAndLoadWebView(null)
                    } catch (_: Exception) {
                        showProblem("JJME had a loading problem. Tap Reload to try again.")
                    }
                    return true
                }
            }
            webChromeClient = WebChromeClient()
        }
        root.addView(webView, LinearLayout.LayoutParams(-1, 0, 1f))
        if (state != null && webView.restoreState(state) == null) {
            webView.loadUrl("https://jjme.onrender.com")
        } else if (state == null) {
            webView.loadUrl("https://jjme.onrender.com")
        }
    }

    private fun showProblem(message: String) {
        this@MainActivity.loadingBar.setVisibility(View.GONE)
        status.text = message
        this@MainActivity.status.setVisibility(View.VISIBLE)
        status.setOnClickListener {
            this@MainActivity.status.setVisibility(View.GONE)
            try {
                if (this::webView.isInitialized) webView.reload()
                else createAndLoadWebView(null)
            } catch (_: Exception) {
                showProblem("Still unable to load. Check your connection and try again.")
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        if (this::webView.isInitialized) webView.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    @Deprecated("Deprecated in Android")
    override fun onBackPressed() {
        if (this::webView.isInitialized && webView.canGoBack()) webView.goBack()
        else super.onBackPressed()
    }

    override fun onDestroy() {
        if (this::webView.isInitialized) {
            webView.stopLoading()
            webView.loadUrl("about:blank")
            webView.removeAllViews()
            webView.destroy()
        }
        super.onDestroy()
    }
}
