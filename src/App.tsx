import { useEffect, useMemo, useState } from "react";
import { supabase } from "./lib/supabase";
import {
  Home, ShoppingBag, Users, Percent, Menu, ChevronRight, ArrowLeft,
  Copy, Send, Zap, ShieldCheck, Clock3, Star, BookOpen, MessageCircle,
  History, Ticket, Bell, FileText, CircleHelp
} from "lucide-react";
import { packages, suppliers, historicalReviews, type Supplier } from "./data";

type Tab = "home" | "shop" | "suppliers" | "actions" | "more";
const money = (n: number) => `${n.toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽`;

export default function App() {
  const [tab, setTab] = useState<Tab>("home");
  const [page, setPage] = useState<"root" | "supplier" | "buy" | "help" | "reviews" | "log" | "orders" | "promos">("root");
  const [chosen, setChosen] = useState<Supplier>(suppliers[0]);
  const [selectedPackage, setSelectedPackage] = useState<number | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [toast, setToast] = useState("");
  const [dbStatus, setDbStatus] = useState<"checking" | "connected" | "error" | "missing">("checking");

  useEffect(() => {
    if (!supabase) {
      setDbStatus("missing");
      return;
    }
    let active = true;
    supabase.from("supplier_stock").select("supplier_id").limit(1).then(({ error }) => {
      if (active) setDbStatus(error ? "error" : "connected");
    });
    return () => { active = false; };
  }, []);

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2200);
  };

  const goTab = (next: Tab) => { setTab(next); setPage("root"); setSelectedPackage(null); };
  const buySupplier = (supplier: Supplier) => { setChosen(supplier); setPage("buy"); setTab("shop"); };
  const copyText = async (value: string) => {
    try { await navigator.clipboard.writeText(value); notify("Скопировано"); }
    catch { notify("Не удалось скопировать"); }
  };

  const content = useMemo(() => {
    if (page === "supplier") return <SupplierProfile supplier={chosen} onBuy={() => buySupplier(chosen)} />;
    if (page === "buy") return <BuyPage supplier={chosen} selected={selectedPackage} setSelected={setSelectedPackage} onOrder={() => notify("Оформление заказов подключим после настройки серверной части")} />;
    if (page === "help") return <HelpPage />;
    if (page === "reviews") return <ReviewsPage />;
    if (page === "log") return <LogPage />;
    if (page === "orders") return <EmptyPage title="Мои заказы" text="Здесь появятся ваши заказы после входа через Telegram." />;
    if (page === "promos") return <EmptyPage title="Мои промокоды" text="Здесь будут отображаться доступные вам промокоды." />;
    if (tab === "home") return <HomePage onShop={() => goTab("shop")} onSupplier={(s) => { setChosen(s); setPage("supplier"); }} />;
    if (tab === "shop") return <ShopPage onBuy={buySupplier} />;
    if (tab === "suppliers") return <SuppliersPage onOpen={(s) => { setChosen(s); setPage("supplier"); }} onBuy={buySupplier} />;
    if (tab === "actions") return <ActionsPage showCode={showCode} setShowCode={setShowCode} onCopy={() => copyText("GIGA5")} />;
    return <MorePage open={setPage} />;
  }, [page, tab, chosen, selectedPackage, showCode]);

  return <div className="app-shell">
    <header className="topbar">
      <button className="brand" onClick={() => goTab("home")} aria-label="На главную"><span className="brand-mark">T2</span><span>GIGA</span></button>
      <span className="online-pill"><i /> {dbStatus === "connected" ? "База доступна" : dbStatus === "checking" ? "Проверка БД" : dbStatus === "error" ? "БД недоступна" : "Демо режим"}</span>
    </header>
    <main className="main-content">
      {page !== "root" && <button className="back-button" onClick={() => setPage("root")}><ArrowLeft size={16}/> Назад</button>}
      {content}
      <footer className="footer">
        <strong>T2 Giga</strong>
        <a href="https://t.me/T2_Giga?direct" target="_blank" rel="noreferrer">Telegram</a>
        <span>© 2026 T2 Giga</span>
      </footer>
    </main>
    {page === "root" && <nav className="bottom-nav">
      <NavItem active={tab==="home"} icon={<Home/>} label="Главная" onClick={() => goTab("home")}/>
      <NavItem active={tab==="shop"} icon={<ShoppingBag/>} label="Магазин" onClick={() => goTab("shop")}/>
      <NavItem active={tab==="suppliers"} icon={<Users/>} label="Поставщики" onClick={() => goTab("suppliers")}/>
      <NavItem active={tab==="actions"} icon={<Percent/>} label="Акции" onClick={() => goTab("actions")}/>
      <NavItem active={tab==="more"} icon={<Menu/>} label="Ещё" onClick={() => goTab("more")}/>
    </nav>}
    {toast && <div className="toast">{toast}</div>}
  </div>;
}

function NavItem({active, icon, label, onClick}:{active:boolean;icon:React.ReactNode;label:string;onClick:()=>void}) {
  return <button className={`nav-item ${active?"active":""}`} onClick={onClick}>{icon}<span>{label}</span></button>;
}
function SectionTitle({eyebrow,title,description}:{eyebrow?:string;title:string;description?:string}) {
  return <div className="section-title">{eyebrow && <span className="eyebrow">{eyebrow}</span>}<h1>{title}</h1>{description && <p>{description}</p>}</div>;
}
function HomePage({onShop,onSupplier}:{onShop:()=>void;onSupplier:(s:Supplier)=>void}) {
  return <>
    <section className="hero">
      <span className="eyebrow">БОЛЬШЕ ВОЗМОЖНОСТЕЙ</span>
      <h1>T2 Giga <em>- больше возможностей для абонентов T2</em></h1>
      <p>Покупка гигабайтов, специальные предложения и акции от поставщиков.</p>
      <div className="hero-stats"><div><b>4</b><span>поставщика</span></div><div><b>120 ГБ</b><span>доступно сейчас</span></div><div><b>399 ГБ</b><span>исторически продано</span></div></div>
    </section>
    <section className="section">
      <div className="section-heading"><div><span className="eyebrow">ВЫБИРАЙТЕ САМИ</span><h2>Популярные поставщики</h2></div><button className="text-button" onClick={onShop}>Магазин <ChevronRight size={16}/></button></div>
      <div className="supplier-grid">{suppliers.slice(0,3).map(s=><SupplierCard key={s.id} supplier={s} onClick={()=>onSupplier(s)}/>)}</div>
    </section>
    <section className="feature-grid">
      <Feature icon={<Zap/>} title="Быстрый выбор" text="Вы сами выбираете поставщика и подходящий пакет."/>
      <Feature icon={<ShieldCheck/>} title="Понятные условия" text="Стоимость и объём известны до подтверждения заказа."/>
      <Feature icon={<Clock3/>} title="Резерв пакета" text="После оформления выбранный объём резервируется."/>
    </section>
    <section className="section">
      <div className="section-heading"><div><span className="eyebrow">КАК ЭТО РАБОТАЕТ</span><h2>Покупка в несколько шагов</h2></div></div>
      <div className="steps">{["Выберите поставщика","Выберите пакет и оформите заказ","Напишите владельцу в Telegram","После проверки оплаты получите ГБ"].map((x,i)=><div className="step" key={x}><b>0{i+1}</b><span>{x}</span></div>)}</div>
    </section>
  </>;
}
function Feature({icon,title,text}:{icon:React.ReactNode;title:string;text:string}) {return <article className="feature-card"><div className="feature-icon">{icon}</div><h3>{title}</h3><p>{text}</p></article>}
function SupplierCard({supplier:s,onClick}:{supplier:Supplier;onClick:()=>void}) {
  return <button className="supplier-card" onClick={onClick}><div className="avatar">{s.avatar}</div><div className="supplier-info"><b>{s.name}</b><span>{s.role}</span></div><div className="stock"><b>{s.stock} ГБ</b><span>доступно</span></div><ChevronRight className="card-arrow"/></button>;
}
function SuppliersPage({onOpen,onBuy}:{onOpen:(s:Supplier)=>void;onBuy:(s:Supplier)=>void}) {
  return <><SectionTitle eyebrow="КАТАЛОГ" title="Поставщики" description="Выберите продавца, сравните доступный объём и перейдите к его предложениям."/><div className="supplier-list">{suppliers.map(s=><div className="supplier-row" key={s.id}><SupplierCard supplier={s} onClick={()=>onOpen(s)}/><button className="button button-primary small" onClick={()=>onBuy(s)}>Купить</button></div>)}</div></>;
}
function ShopPage({onBuy}:{onBuy:(s:Supplier)=>void}) {
  return <><SectionTitle eyebrow="ПОКУПКА ГИГАБАЙТОВ" title="Магазин" description="Сначала выберите поставщика. У каждого продавца свой прайс и доступный объём."/><div className="notice"><Clock3 size={18}/><span><b>Обновление доступности</b><small>Даты обновления будут показаны после настройки данных поставщиков.</small></span></div><div className="supplier-grid">{suppliers.map(s=><div className="shop-supplier" key={s.id}><SupplierCard supplier={s} onClick={()=>onBuy(s)}/><button className="button button-primary full" onClick={()=>onBuy(s)}>Выбрать поставщика</button></div>)}</div></>;
}
function SupplierProfile({supplier:s,onBuy}:{supplier:Supplier;onBuy:()=>void}) {
  return <><SectionTitle eyebrow="ПРОФИЛЬ ПРОДАВЦА" title={s.name} description={s.role}/><div className="profile-hero"><div className="avatar big">{s.avatar}</div><div><h2>{s.name} · {s.role}</h2><p>Доступно для покупки: <b className="green">{s.stock} ГБ</b></p><span className="muted">Пока нет оценок</span></div></div><div className="metric-grid"><Metric label="Всего продано" value={`${s.sold} ГБ`}/><Metric label="За период" value={`${s.period} ГБ`}/><Metric label="Доступно сейчас" value={`${s.stock} ГБ`}/></div><div className="section-heading"><h2>Пакеты и цены</h2></div><PackageList supplier={s}/><button className="button button-primary full" onClick={onBuy}>Купить у {s.name}</button><div className="empty-panel"><Star/><b>Пока нет оценок</b><span>Здесь появятся отзывы, привязанные к этому поставщику.</span></div></>;
}
function Metric({label,value}:{label:string;value:string}) {return <div className="metric"><span>{label}</span><b>{value}</b></div>}
function PackageList({supplier:s}:{supplier:Supplier}) {
  return <div className="package-list">{packages.map((p,i)=><div className="package-row" key={p.gb}><div><b>{p.gb} ГБ</b>{p.hit&&<span className="hit">ХИТ</span>}<small>Скидка {p.discount}</small></div><strong>{money(s.prices[i])}</strong></div>)}</div>;
}
function BuyPage({supplier:s,selected,setSelected,onOrder}:{supplier:Supplier;selected:number|null;setSelected:(v:number)=>void;onOrder:()=>void}) {
  const [checked,setChecked] = useState(false);
  return <><SectionTitle eyebrow="ВЫБОР ПАКЕТА" title={`Покупка у ${s.name}`} description={`Доступно для покупки: ${s.stock} ГБ`}/><div className="package-choices">{packages.map((p,i)=>{const unavailable=p.gb>s.stock;return <button disabled={unavailable} className={`package-choice ${selected===i?"selected":""}`} key={p.gb} onClick={()=>setSelected(i)}><span><b>{p.gb} ГБ</b>{p.hit&&<i>ХИТ</i>}{unavailable&&<small>Недостаточно ГБ</small>}</span><strong>{money(s.prices[i])}</strong></button>})}</div><label className="check-row"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/><span>Я проверил поставщика, объём гигабайтов и стоимость заказа. С условиями покупки ознакомлен.</span></label><button className="button button-primary full" disabled={selected===null||!checked} onClick={onOrder}>Подтвердить заказ</button><p className="hint">Пока включён демонстрационный режим: создание реальных заказов отключено до подключения и проверки серверной части.</p></>;
}
function ActionsPage({showCode,setShowCode,onCopy}:{showCode:boolean;setShowCode:(v:boolean)=>void;onCopy:()=>void}) {
  return <><SectionTitle eyebrow="СПЕЦИАЛЬНЫЕ ПРЕДЛОЖЕНИЯ" title="Акции" description="Актуальные предложения T2 Giga и поставщиков."/><div className="empty-panel"><Percent/><b>Пока нет опубликованных акций</b><span>Новые предложения появятся здесь.</span></div><div className="promo-card"><span className="eyebrow">ПРИМЕР ПУБЛИЧНОГО ПРОМОКОДА</span><h2>Скидка на покупку</h2><p>Демонстрационная карточка интерфейса. Не является действующим предложением.</p>{showCode&&<code>GIGA5</code>}<button className="button button-outline full" onClick={()=>showCode?onCopy():setShowCode(true)}>{showCode?<><Copy size={16}/> Скопировать код</>:"Показать промокод"}</button></div></>;
}
function MorePage({open}:{open:(p:"help"|"reviews"|"log"|"orders"|"promos")=>void}) {
  const items = [{t:"Отзывы",d:"Исторические отзывы и новые оценки",i:<MessageCircle/>,p:"reviews" as const},{t:"Журнал продаж",d:"Публичные события передачи ГБ",i:<History/>,p:"log" as const},{t:"Помощь",d:"Инструкция и ответы на вопросы",i:<CircleHelp/>,p:"help" as const},{t:"Мои заказы",d:"История ваших покупок",i:<ShoppingBag/>,p:"orders" as const},{t:"Мои промокоды",d:"Персональные предложения",i:<Ticket/>,p:"promos" as const},{t:"Уведомления",d:"События и изменения заказов",i:<Bell/>,p:"orders" as const},{t:"Политика конфиденциальности",d:"Обработка персональных данных",i:<FileText/>,p:"help" as const},{t:"Условия покупки",d:"Правила оформления и получения ГБ",i:<BookOpen/>,p:"help" as const}];
  return <><SectionTitle eyebrow="НАВИГАЦИЯ" title="Ещё" description="Дополнительные разделы T2 Giga."/><div className="menu-list">{items.map(x=><button key={x.t} className="menu-row" onClick={()=>open(x.p)}><span className="menu-icon">{x.i}</span><span><b>{x.t}</b><small>{x.d}</small></span><ChevronRight/></button>)}</div></>;
}
function HelpPage() {
  return <><SectionTitle eyebrow="ПОДДЕРЖКА" title="Помощь" description="Как выбрать поставщика и оформить покупку."/><div className="help-block"><h2>Как приобрести ГБ</h2><ol><li>Откройте раздел «Поставщики» и выберите подходящего продавца.</li><li>Нажмите «Купить» в карточке выбранного поставщика.</li><li>Выберите пакет гигабайтов и проверьте стоимость.</li><li>Подтвердите заказ и перейдите в личные сообщения T2 Giga.</li><li>Отправьте владельцу номер заказа. Он сообщит реквизиты для оплаты.</li><li>После проверки поступления оплаты владелец согласует передачу гигабайтов.</li><li>После завершения покупки вы сможете оставить отзыв о поставщике.</li></ol></div><div className="help-block"><h2>Условия услуги</h2><p>Перед покупкой убедитесь, что ваш тариф поддерживает получение гигабайтов через услугу «Делитесь гигабайтами». Условия услуги уточняйте в официальных материалах T2.</p></div></>;
}
function ReviewsPage() {
  return <><SectionTitle eyebrow="ОТЗЫВЫ" title="Отзывы покупателей" description="Исторические отзывы исходного проекта. Они пока не привязаны к поставщикам."/><div className="review-list">{historicalReviews.map((r,i)=><article className="review" key={i}><div className="review-top"><b>{r[0]}</b><span>{r[1]} · {r[2]}</span></div><p>{r[3]}</p></article>)}</div></>;
}
function LogPage() {return <><SectionTitle eyebrow="ПРОЗРАЧНОСТЬ" title="Журнал продаж" description="Публичные записи будут появляться после фактической передачи гигабайтов."/><div className="empty-panel"><History/><b>Пока нет новых событий</b><span>Исторические объёмы не превращаются в фиктивные записи журнала.</span></div></>}
function EmptyPage({title,text}:{title:string;text:string}) {return <><SectionTitle eyebrow="ЛИЧНЫЙ РАЗДЕЛ" title={title} description={text}/><div className="empty-panel"><ShieldCheck/><b>Требуется вход через Telegram</b><span>Подключение авторизации будет выполнено на следующем этапе.</span></div></>}
