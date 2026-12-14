import {createContext,useCallback,useContext,useLayoutEffect,useRef,useState,type KeyboardEvent,type MouseEvent,type ReactNode} from 'react';
import {useTranslation} from './i18n';

export type MenuAction={label:string;icon?:ReactNode;run:()=>void;disabled?:boolean;separator?:boolean;shortcut?:string};
type Request={label:string;actions:MenuAction[];anchor:HTMLElement;x:number;y:number};
type OpenMenu=(request:Request)=>void;
const Context=createContext<OpenMenu>(()=>{});

export function useActionMenu(){
  const open=useContext(Context);
  return {
    context:(label:string,actions:MenuAction[])=>({
      onContextMenu:(event:MouseEvent<HTMLElement>)=>{
        event.preventDefault();
        event.stopPropagation();
        open({label,actions,anchor:event.currentTarget,x:event.clientX,y:event.clientY});
      },
      onKeyDown:(event:KeyboardEvent<HTMLElement>)=>{
        if(event.key!=='ContextMenu'&&!(event.shiftKey&&event.key==='F10'))return;
        event.preventDefault();event.stopPropagation();
        const focused=document.activeElement;
        const anchor=focused instanceof HTMLElement&&event.currentTarget.contains(focused)?focused:event.currentTarget;
        const bounds=anchor.getBoundingClientRect();
        open({label,actions,anchor,x:bounds.left,y:bounds.bottom});
      }
    }),
    open:(label:string,actions:MenuAction[],anchor:HTMLElement)=>{
      const bounds=anchor.getBoundingClientRect();
      open({label,actions,anchor,x:bounds.left,y:bounds.bottom});
    },
    show:open
  };
}

export function ActionMenus({children}:{children:ReactNode}){
  const {t}=useTranslation();
  const [menu,setMenu]=useState<Request>();
  const popup=useRef<HTMLDivElement>(null);
  const dismiss=useCallback((restore=true)=>{
    if(restore&&menu?.anchor.isConnected)menu.anchor.focus();
    setMenu(undefined);
  },[menu]);
  useLayoutEffect(()=>{
    if(!menu||!popup.current)return;
    const node=popup.current;
    node.style.left=Math.max(4,Math.min(menu.x,window.innerWidth-node.offsetWidth-4))+'px';
    node.style.top=Math.max(4,Math.min(menu.y,window.innerHeight-node.offsetHeight-4))+'px';
    node.querySelector<HTMLButtonElement>('button[role=menuitem]:not([disabled])')?.focus();
    const close=()=>dismiss(false);
    window.addEventListener('blur',close);
    window.addEventListener('resize',close);
    return ()=>{window.removeEventListener('blur',close);window.removeEventListener('resize',close);};
  },[menu,dismiss]);
  return <Context.Provider value={setMenu}>
    {children}
    {menu&&<div className="action-menu-layer" onPointerDown={event=>{if(event.target===event.currentTarget)dismiss();}}
      onContextMenu={event=>{event.preventDefault();if(event.target===event.currentTarget)dismiss();}}>
      <div className="action-menu" role="menu" aria-label={t(menu.label)} ref={popup}
        onKeyDown={event=>{
          if(event.key==='Escape'||event.key==='Tab'){
            if(event.key==='Escape')event.preventDefault();
            dismiss();return;
          }
          if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
          event.preventDefault();
          const items=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role=menuitem]:not([disabled])'));
          const index=items.indexOf(document.activeElement as HTMLButtonElement);
          const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowUp'?-1:1)+items.length)%items.length;
          items[next]?.focus();
        }}>
        {menu.actions.map(item=><div key={item.label}>
          {item.separator&&<div className="action-menu-rule" role="separator"/>}
          <button role="menuitem" disabled={item.disabled} className="action-menu-item"
            onClick={()=>{dismiss(false);item.run();}}>{item.icon}<span>{t(item.label)}</span>{item.shortcut&&<kbd aria-hidden="true">{item.shortcut}</kbd>}</button>
        </div>)}
      </div>
    </div>}
  </Context.Provider>;
}
