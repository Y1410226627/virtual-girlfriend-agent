package app.hercompanion.client;

import android.app.Activity;
import android.os.Bundle;
import android.content.Intent;
import android.net.Uri;
import android.webkit.*;
import android.widget.FrameLayout;
import java.util.ArrayList;

public final class ChatActivity extends Activity {
    private static final String[] LANGS = {"zh-CN","zh-TW","en","fr","ru","es","ar"};
    private WebView web;
    private Uri origin;
    private ValueCallback<Uri[]> upload;
    private static final int PICK_FILE = 40;

    private boolean allowed(Uri uri) {
        return origin.getScheme().equals(uri.getScheme()) &&
                origin.getEncodedAuthority().equals(uri.getEncodedAuthority());
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        String host = getIntent().getStringExtra("host");
        int language = getIntent().getIntExtra("language", 0);
        origin = Uri.parse(host);
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !allowed(request.getUrl());
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if(request.isForMainFrame()) {
                    android.widget.Toast.makeText(ChatActivity.this,error.getDescription(),android.widget.Toast.LENGTH_LONG).show();
                    finish();
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (upload!=null || view.getUrl()==null || !allowed(Uri.parse(view.getUrl()))) return false;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("*/*");
                pick.putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"image/*","text/plain","text/markdown"});
                pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
                if(pick.resolveActivity(getPackageManager())==null)return false;
                upload=callback;
                startActivityForResult(pick,PICK_FILE);
                return true;
            }
        });
        // Resize the viewport itself so fixed web controls stay clear of the system bars.
        FrameLayout viewport = new FrameLayout(this);
        viewport.setBackgroundColor(0xfffff8f6);
        viewport.addView(web, FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
        viewport.setOnApplyWindowInsetsListener((view,insets)->{
            view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(viewport);
        MainActivity.lightBars(this);
        cookies.setCookie(host,"her_language="+LANGS[language]+"; Path=/; SameSite=Lax",ok->{
            if(!isFinishing()&&!isDestroyed())web.loadUrl(host+"/");
        });
    }

    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if(request!=PICK_FILE || upload==null)return;
        ArrayList<Uri> selected = new ArrayList<>();
        if(result==RESULT_OK && data!=null) {
            if(data.getClipData()!=null){
                for(int i=0;i<Math.min(2,data.getClipData().getItemCount());i++)
                    selected.add(data.getClipData().getItemAt(i).getUri());
            } else if(data.getData()!=null)selected.add(data.getData());
        }
        selected.removeIf(u->u==null || !"content".equals(u.getScheme()));
        upload.onReceiveValue(selected.isEmpty()?null:selected.toArray(new Uri[0]));
        upload=null;
    }

    @Override public void onBackPressed() {
        if(web.canGoBack())web.goBack();
        else finish();
    }
    @Override protected void onDestroy(){
        if(upload!=null)upload.onReceiveValue(null);
        web.destroy();
        super.onDestroy();
    }
}
