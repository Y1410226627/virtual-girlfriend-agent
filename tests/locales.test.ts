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
