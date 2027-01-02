package app.hercompanion.client;

import android.app.Activity;
import android.content.Intent;

import android.os.Bundle;
import android.view.View;
import android.widget.*;
import java.net.URI;
import java.util.Locale;

public final class MainActivity extends Activity {
    private static final String[] names = {"简体中文","繁體中文","English","Français","Русский","Español","العربية"};
    private static final String[][] words = {
        {"连接","連線","Connect","Connexion","Подключиться","Conectar","اتصال"},
        {"电脑上的服务地址","電腦上的服務位址","Server URL on your PC","Adresse du serveur sur le PC","Адрес сервера на ПК","URL del servidor en el PC","عنوان الخادم على الكمبيوتر"},
        {"仅在可信网络使用。HTTP 传输未加密。","僅在可信網路使用。HTTP 傳輸未加密。","Use a trusted network. HTTP is unencrypted.","Utilisez un réseau de confiance. HTTP est en clair.","Используйте доверенную сеть. HTTP не шифруется.","Usa una red de confianza. HTTP no está cifrado.","استخدم شبكة موثوقة. اتصال HTTP غير مشفر."},
        {"地址无效或连接失败","位址無效或連線失敗","Invalid address or connection failed","Adresse invalide ou connexion impossible","Неверный адрес или ошибка подключения","Dirección no válida o conexión fallida","عنوان غير صالح أو تعذر الاتصال"}
    };
    static void lightBars(Activity activity) {
        android.view.Window window = activity.getWindow();
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            android.view.WindowInsetsController bars = window.getInsetsController();
            int light = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (bars != null) bars.setSystemBarsAppearance(light, light);
        } else {
            window.setStatusBarColor(0xfffff8f6);
            window.setNavigationBarColor(0xfffff8f6);
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
    }
    private int selected;
    private int dp(int n) {
        return Math.round(n * getResources().getDisplayMetrics().density);
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        final android.content.SharedPreferences prefs = getPreferences(MODE_PRIVATE);
        String lang = Locale.getDefault().getLanguage();
        int auto = java.util.Arrays.asList("zh","zh","en","fr","ru","es","ar").indexOf(lang);
        if ("zh".equals(lang) && Locale.getDefault().toLanguageTag().matches(".*(TW|HK|Hant|MO).*")) auto=1;
        selected=prefs.getInt("lang",auto<0?2:auto);
        ScrollView scroll = new ScrollView(this);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(26),dp(64),dp(26),dp(32));
        scroll.addView(form);
        scroll.setBackgroundColor(0xfffff8f6);
        TextView title = new TextView(this);
        title.setText("Her Companion");
        title.setTextSize(28);
        title.setTextColor(0xff912848);
        form.addView(title);
        Spinner picker = new Spinner(this);
        picker.setAdapter(new ArrayAdapter<String>(this,android.R.layout.simple_spinner_dropdown_item,names));
        picker.setSelection(selected);
        form.addView(picker,-1,dp(68));
        TextView label = new TextView(this);
        form.addView(label);
        EditText address = new EditText(this);
        address.setSelectAllOnFocus(true);
        address.setHint("https://…");
        address.setTextDirection(View.TEXT_DIRECTION_LTR);
        address.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(prefs.getString("host",""));
        form.addView(address);
        TextView note = new TextView(this);
        note.setPadding(0,dp(12),0,dp(18));
        form.addView(note);
        Button go = new Button(this);
        go.setAllCaps(false);
        go.setTextColor(0xffffffff);
        go.setBackgroundColor(0xff972e51);
        form.addView(go,-1,dp(52));
        picker.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener(){
            public void onNothingSelected(AdapterView<?> parent) {}
            public void onItemSelected(AdapterView<?> parent,View view,int i,long id) {
                selected=i;
                prefs.edit().putInt("lang",i).apply();
                form.setLayoutDirection(i==6?View.LAYOUT_DIRECTION_RTL:View.LAYOUT_DIRECTION_LTR);
                go.setText(words[0][i]);
                label.setText(words[1][i]);
                note.setText(words[2][i]);
            }
        });
        go.setOnClickListener(v->{
            try {
                URI u=new URI(address.getText().toString().trim());
                if (!("https".equals(u.getScheme())||"http".equals(u.getScheme())) || u.getHost()==null ||
                    u.getRawUserInfo()!=null || u.getRawQuery()!=null || u.getRawFragment()!=null ||
                    !u.getPath().matches("/?") || u.getPort()>65535 || u.getPort()==0) throw new IllegalArgumentException();
                String host=u.getScheme()+"://"+u.getRawAuthority();
                startActivity(new Intent(this, ChatActivity.class).putExtra("host", host).putExtra("language",selected));
                prefs.edit().putString("host",host).apply();
            } catch(Exception e) {
                address.setError(words[3][selected]);
            }
        });
        scroll.setOnApplyWindowInsetsListener((view,insets)->{
            view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(scroll);
        lightBars(this);
    }
}
