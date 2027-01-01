package com.machokoto.ai;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public final class MainActivity extends Activity {
    private static final String APP_URL =
            "https://machokoto1.github.io/machokoto-AI-/machokoto-chat.html";
    private static final String APP_HOST = "machokoto1.github.io";
    private static final int FILE_CHOOSER_REQUEST = 1001;

    private WebView webView;
    private ValueCallback<Uri[]> fileChooserCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.rgb(13, 13, 12));
        getWindow().setNavigationBarColor(Color.rgb(13, 13, 12));

        webView = new WebView(this);
        webView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setBackgroundColor(Color.rgb(13, 13, 12));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isAppUrl(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !isAppUrl(Uri.parse(url));
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (fileChooserCallback != null) {
                    completeFileChooser(null);
                }
                fileChooserCallback = callback;
                try {
                    startActivityForResult(createFileChooserIntent(params), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (ActivityNotFoundException exception) {
                    try {
                        startActivityForResult(createFallbackFileChooserIntent(params),
                                FILE_CHOOSER_REQUEST);
                        return true;
                    } catch (ActivityNotFoundException fallbackException) {
                        completeFileChooser(null);
                        reportFileChooserStatus(
                                "No file picker is available. Enable a file manager and try again.",
                                "error");
                        return true;
                    }
                }
            }
        });

        setContentView(webView);
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) {
            webView.loadUrl(APP_URL);
        }
    }

    private boolean isAppUrl(Uri uri) {
        return "https".equalsIgnoreCase(uri.getScheme())
                && APP_HOST.equalsIgnoreCase(uri.getHost());
    }

    private Intent createFileChooserIntent(WebChromeClient.FileChooserParams params) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");

        String[] acceptTypes = params.getAcceptTypes();
        Set<String> mimeTypes = new LinkedHashSet<>();
        if (acceptTypes != null) {
            for (String acceptType : acceptTypes) {
                if (acceptType == null) {
                    continue;
                }
                for (String candidate : acceptType.split(",")) {
                    String mimeType = candidate.trim().toLowerCase(Locale.ROOT);
                    if (mimeType.contains("/") && !mimeType.equals("*/*")) {
                        mimeTypes.add(mimeType);
                    }
                }
            }
        }
        if (!mimeTypes.isEmpty()) {
            intent.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toArray(new String[0]));
        }

        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE);
        return intent;
    }

    private Intent createFallbackFileChooserIntent(WebChromeClient.FileChooserParams params) {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE);
        return intent;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST) {
            completeFileChooser(resultCode == RESULT_OK ? data : null);
            if (resultCode != RESULT_OK) {
                reportFileChooserStatus("No file selected.", "neutral");
            }
        }
    }

    private void completeFileChooser(Intent data) {
        ValueCallback<Uri[]> callback = fileChooserCallback;
        fileChooserCallback = null;
        if (callback == null) {
            return;
        }

        List<Uri> selectedUris = new ArrayList<>();
        if (data != null) {
            ClipData clipData = data.getClipData();
            if (clipData != null) {
                for (int index = 0; index < clipData.getItemCount(); index++) {
                    Uri uri = clipData.getItemAt(index).getUri();
                    if (uri != null && !selectedUris.contains(uri)) {
                        selectedUris.add(uri);
                    }
                }
            }
            Uri selectedUri = data.getData();
            if (selectedUri != null && !selectedUris.contains(selectedUri)) {
                selectedUris.add(selectedUri);
            }
        }

        if (selectedUris.isEmpty()) {
            callback.onReceiveValue(null);
            reportFileChooserStatus("The selected file could not be opened. Try another file.",
                    "error");
            return;
        }
        callback.onReceiveValue(selectedUris.toArray(new Uri[0]));
    }

    private void reportFileChooserStatus(String message, String state) {
        if (webView == null) {
            return;
        }
        webView.evaluateJavascript(
                "if(window.machokotoSetAttachmentStatus){"
                        + "window.machokotoSetAttachmentStatus("
                        + JSONObject.quote(message) + ","
                        + JSONObject.quote(state) + ");}",
                null);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        webView.saveState(outState);
        super.onSaveInstanceState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (fileChooserCallback != null) {
            fileChooserCallback.onReceiveValue(null);
            fileChooserCallback = null;
        }
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
        }
        super.onDestroy();
    }
}
