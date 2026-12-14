import {createContext,useContext} from 'react';
import messages from '../locales/strings.json';

export type Locale='en'|'zh-CN'|'ja-JP';
const strings:Record<string,string[]>=messages;
type Substitutions=Record<string,string|number>;

export const languages:readonly {value:Locale;label:string}[]=[
  {value:'en',label:'English'},{value:'zh-CN',label:'简体中文'},{value:'ja-JP',label:'日本語'}
];

export function localeOf(value:unknown):Locale{
  return typeof value==='string'&&value.toLowerCase().startsWith('zh')?'zh-CN':
    typeof value==='string'&&value.toLowerCase().startsWith('ja')?'ja-JP':'en';
}

export function translator(locale:Locale){
  return (key:string,substitutions?:Substitutions)=>{
    const text=locale==='en'?key:strings[key]?.[locale==='zh-CN'?0:1]??key;
    return substitutions?text.replace(/\{(\w+)\}/g,(match,name:string)=>String(substitutions[name]??match)):text;
  };
}

export const LanguageContext=createContext({locale:'en' as Locale,t:translator('en')});
export const useTranslation=()=>useContext(LanguageContext);
