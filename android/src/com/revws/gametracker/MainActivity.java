package com.revws.gametracker;

import android.app.Activity;
import android.app.AppOpsManager;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.provider.Settings;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private WebView webView;
    private SharedPreferences prefs;
    private final ExecutorService executor = Executors.newCachedThreadPool();

    private static final String[] KNOWN_GAMES = new String[]{
        "com.roblox", "com.mojang.minecraft", "com.tencent.ig", "com.pubg", "com.dts.freefire",
        "com.mobile.legends", "com.miHoYo.GenshinImpact", "com.activision.callofduty",
        "com.supercell", "jp.konami.pesam", "com.ea.gp.fifamobile", "com.gameloft",
        "com.nianticlabs", "com.nekki", "com.innersloth", "com.chucklefish.stardewvalley",
        "com.HoYoverse", "com.kurogame", "com.levelinfinite", "com.netmarble"
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window win = getWindow();
        if (Build.VERSION.SDK_INT >= 21) {
            win.setStatusBarColor(Color.parseColor("#0b0f17"));
            win.setNavigationBarColor(Color.parseColor("#0b0f17"));
        }

        prefs = getSharedPreferences("gametracker_prefs", MODE_PRIVATE);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0b0f17"));
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setAllowFileAccess(true);
        if (Build.VERSION.SDK_INT >= 21) {
            ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient());
        webView.addJavascriptInterface(new TrackerBridge(), "AndroidTracker");

        setContentView(webView);
        webView.loadUrl("file:///android_asset/index.html");
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    private boolean isLikelyGame(ApplicationInfo app, PackageManager pm) {
        if (Build.VERSION.SDK_INT >= 26 && app.category == ApplicationInfo.CATEGORY_GAME) {
            return true;
        }
        if ((app.flags & ApplicationInfo.FLAG_IS_GAME) != 0) {
            return true;
        }
        String pkg = app.packageName.toLowerCase(Locale.US);
        if (pkg.contains(".game") || pkg.contains("game.")) return true;
        for (String k : KNOWN_GAMES) {
            if (pkg.startsWith(k.toLowerCase(Locale.US))) return true;
        }
        return false;
    }

    public class TrackerBridge {
        @JavascriptInterface
        public String loadState() {
            return prefs.getString("state_json", "");
        }

        @JavascriptInterface
        public void saveState(String json) {
            prefs.edit().putString("state_json", json == null ? "" : json).apply();
        }

        @JavascriptInterface
        public boolean hasUsagePermission() {
            try {
                AppOpsManager appOps = (AppOpsManager) getSystemService(Context.APP_OPS_SERVICE);
                int mode = appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), getPackageName());
                return mode == AppOpsManager.MODE_ALLOWED;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void openUsageSettings() {
            try {
                Intent i = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public boolean launchPackage(String pkg) {
            try {
                Intent i = getPackageManager().getLaunchIntentForPackage(pkg);
                if (i != null) {
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                    return true;
                }
            } catch (Exception ignored) {
            }
            return false;
        }

        @JavascriptInterface
        public void openUrl(String url) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public String scanInstalledGames() {
            JSONArray arr = new JSONArray();
            try {
                PackageManager pm = getPackageManager();
                Map<String, UsageStats> usageMap = new HashMap<>();
                if (hasUsagePermission()) {
                    UsageStatsManager usm = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
                    long now = System.currentTimeMillis();
                    long yearAgo = now - (365L * 24L * 3600L * 1000L);
                    List<UsageStats> stats = usm.queryUsageStats(UsageStatsManager.INTERVAL_YEARLY, yearAgo, now);
                    if (stats != null) {
                        for (UsageStats s : stats) {
                            UsageStats prev = usageMap.get(s.getPackageName());
                            if (prev == null || s.getTotalTimeInForeground() > prev.getTotalTimeInForeground()) {
                                usageMap.put(s.getPackageName(), s);
                            }
                        }
                    }
                }

                List<ApplicationInfo> apps = pm.getInstalledApplications(0);
                List<JSONObject> found = new java.util.ArrayList<>();
                for (ApplicationInfo app : apps) {
                    if (pm.getLaunchIntentForPackage(app.packageName) == null) continue;
                    if (!isLikelyGame(app, pm)) continue;

                    String label = String.valueOf(pm.getApplicationLabel(app)).trim();
                    UsageStats st = usageMap.get(app.packageName);
                    long sec = st != null ? (st.getTotalTimeInForeground() / 1000L) : 0L;
                    long lastUsed = st != null ? st.getLastTimeUsed() : 0L;

                    JSONObject obj = new JSONObject();
                    obj.put("packageName", app.packageName);
                    obj.put("title", label);
                    obj.put("playtimeSeconds", sec);
                    obj.put("lastPlayedMs", lastUsed);
                    found.add(obj);
                }

                Collections.sort(found, new Comparator<JSONObject>() {
                    @Override
                    public int compare(JSONObject a, JSONObject b) {
                        return Long.compare(b.optLong("playtimeSeconds", 0L), a.optLong("playtimeSeconds", 0L));
                    }
                });
                for (JSONObject o : found) arr.put(o);
            } catch (Exception ignored) {
            }
            return arr.toString();
        }

        @JavascriptInterface
        public void httpGetAsync(final String reqId, final String urlStr) {
            executor.execute(new Runnable() {
                @Override
                public void run() {
                    int status = 0;
                    String body = "";
                    HttpURLConnection conn = null;
                    try {
                        URL url = new URL(urlStr);
                        conn = (HttpURLConnection) url.openConnection();
                        conn.setRequestMethod("GET");
                        conn.setConnectTimeout(10000);
                        conn.setReadTimeout(12000);
                        conn.setRequestProperty("User-Agent", "GameTracker-Android/1.1.0");
                        status = conn.getResponseCode();
                        BufferedReader br = new BufferedReader(new InputStreamReader(
                                status >= 400 && conn.getErrorStream() != null ? conn.getErrorStream() : conn.getInputStream(),
                                "UTF-8"));
                        StringBuilder sb = new StringBuilder();
                        String line;
                        while ((line = br.readLine()) != null) sb.append(line).append('\n');
                        br.close();
                        body = sb.toString();
                    } catch (Exception e) {
                        body = e.getMessage() != null ? e.getMessage() : "Network error";
                    } finally {
                        if (conn != null) conn.disconnect();
                    }

                    final int finalStatus = status;
                    final String safeId = JSONObject.quote(reqId);
                    final String safeBody = JSONObject.quote(body);
                    webView.post(new Runnable() {
                        @Override
                        public void run() {
                            String js = "window.__onAndroidHttp && window.__onAndroidHttp(" + safeId + "," + finalStatus + "," + safeBody + ");";
                            if (Build.VERSION.SDK_INT >= 19) {
                                webView.evaluateJavascript(js, null);
                            } else {
                                webView.loadUrl("javascript:" + js);
                            }
                        }
                    });
                }
            });
        }
    }
}
