import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { locales, names, strings, languageIndex, translate } from '../src/lib/locales.ts';
import { loginPage } from '../src/lib/access.ts';

test('七个界面选项逐条覆盖，未知语言和动态内容回退原文',()=>{
  assert.deepEqual(locales,['zh-CN','zh-TW','en','fr','ru','es','ar']);
  assert.equal(names.length,locales.length);
  for(const [word,translations] of strings) {
    assert.equal(translations.length,locales.length,word);
    assert.ok(translations.every(s=>s.trim().length>0),word);
    assert.equal(translations[0],word);
  }
  assert.equal(languageIndex('other'),0);
  assert.equal(translate('来自个人资料的名字',3),'来自个人资料的名字');
  assert.equal(translate('设置',languageIndex('fr')),'Paramètres');
  assert.equal(translate('聊天',languageIndex('en')),'Chat');
});

test('访问页通过白名单选择语言和方向，文档包含各版跳转和两个安装包',()=>{
  for(const [i,code] of locales.entries()){
    const html=loginPage('',code);
    assert.ok(html.includes('lang="'+code+'"'));
    assert.ok(html.includes('dir="'+(code==='ar'?'rtl':'ltr')+'"'));
    assert.ok(html.includes(translate('输入访问口令',i)));
    const doc=readFileSync(i===0?'README.md':'README.'+code+'.md','utf8');
    for(const name of names)assert.ok(doc.includes(name));
    assert.match(doc,/Her-Setup-x64\.exe/);
    assert.match(doc,/Her-Android\.apk/);
  }
  assert.doesNotMatch(loginPage('','"><script>'),/<script>/);
});

test('聊天顶栏和心动等级随语言切换，保留未知的动态心情',()=>{
  for (const word of ['初识期','试探期','加深期','融合期','承诺期','好奇','平静','状态','关系面板','心动指数','初识','心安']) {
    assert.ok(strings.has(word),word);
    for(const lang of ['en','fr','ru','ar','es']){
      assert.doesNotMatch(translate(word,languageIndex(lang)),/[一-鿿]/);
    }
  }
  assert.equal(translate('初识期',languageIndex('zh-TW')),'初識期');
  assert.equal(translate('想吃一块蛋糕',2),'想吃一块蛋糕');
});

test('Android 入口与网页的语言顺序一致，窗口挂载后才操作系统栏',()=>{
  const activity = (name:string)=>readFileSync('packaging/android/'+name+'Activity.java','utf8');
  const main = activity('Main');
  const chat = activity('Chat');
  const values = (src:string,key:string)=>src.match(new RegExp(key+' = [^{]*[{]([^}]+)[}]'))?.[1];
  assert.deepEqual(JSON.parse('['+values(main,'names')+']'),names);
  assert.deepEqual(JSON.parse('['+values(chat,'LANGS')+']'),locales);
  for(const src of [main,chat]) {
    const mounted = src.indexOf('setContentView(');
    assert.ok(mounted>=0 && src.indexOf('lightBars(this)')>mounted);
  }
});
