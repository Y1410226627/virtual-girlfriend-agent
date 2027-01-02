'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import {locales,names,languageIndex,translate} from '@/lib/locales';
const Language = createContext({index:0, select:(_index:number)=>{}});
export function useTranslate(){
  const {index}=useContext(Language);
  return (word:string)=>translate(word,index);
}

export function LocaleProvider({children}:{children:ReactNode}) {
  const [index,select]=useState(0);
  useEffect(()=>{
    function sync(){
      const cookie=document.cookie.match(/(?:^|; )her_language=([^;]+)/)?.[1];
      select(languageIndex(cookie || localStorage.getItem('ui-locale') || undefined));
    }
    sync();
    window.addEventListener('storage',sync);
    window.addEventListener('pageshow',sync);
    return ()=>{
      window.removeEventListener('storage',sync);
      window.removeEventListener('pageshow',sync);
    };
  },[]);
  useEffect(()=>{
    document.title=translate('她 · 虚拟女友',index);
    document.documentElement.lang=locales[index]!;
    document.documentElement.dir=locales[index]==='ar'?'rtl':'ltr';
  },[index]);
  return <Language.Provider value={{index,select}}>{children}</Language.Provider>;
}
export function LanguagePicker(){
  const {index,select}=useContext(Language);
  return <label className="mb-3 flex items-center gap-2 text-sm">
    <span aria-hidden="true">🌐</span>
    <select aria-label="Language / 语言" className="input min-w-0" value={index} onChange={e=>{
      const n=Number(e.target.value);
      localStorage.setItem('ui-locale',locales[n]!);
      document.cookie='her_language='+locales[n]+'; Path=/; SameSite=Lax; Max-Age=31536000';
      select(n);
    }}>
      {names.map((name,i)=><option key={name} value={i} lang={locales[i]}>{name}</option>)}
    </select>
  </label>;
}
export function LocalText({value}:{value:string}){
  const translate=useTranslate();
  return <>{translate(value)}</>;
}
