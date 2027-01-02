import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./lib/supabase";
import {
  Home, ShoppingBag, Users, Percent, Menu, ChevronRight, ArrowLeft,
  Zap, ShieldCheck, Clock3, Star, BookOpen, MessageCircle, Wifi,
  History, Ticket, Bell, FileText, CircleHelp, UserRound, Send, Truck,
  ClipboardList, Copy
} from "lucide-react";

type Tab = "home" | "shop" | "suppliers" | "actions" | "profile" | "more";
type Page = "root" | "supplier" | "package" | "buy" | "partner-offer" | "event" | "help" | "privacy" | "terms" | "reviews" | "log" | "orders" | "promos" | "notifications" | "admin" | "savings-pot";
type PackageItem = { id: string; gb: number; publicNumber: number };
type Supplier = {
  id: string; publicNumber: number; name: string; role: string; stock: number;
  avatar: string; prices: Record<number, number>; restockDay: number | null;
};
type Review = { author: string; review_date: string; package_label: string; body: string; supplier_id?: string | null };

declare global {
  interface Window {
    Telegram?: { WebApp?: { initData: string; ready: () => void; expand: () => void; downloadFile?: (params: { url: string; file_name: string }, callback?: (accepted: boolean) => void) => void; openLink?: (url: string) => void } };
  }
}
const money = (n: number) => `${n.toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽`;
const publicId = (prefix: string, value: number, width = 6) => `${prefix}-${String(value).padStart(width, "0")}`;

type AdminSelectOption = { value: string; label: string };
function AdminSelect({value,onChange,options,placeholder="Выберите вариант",searchable=false}:{value:string;onChange:(value:string)=>void;options:AdminSelectOption[];placeholder?:string;searchable?:boolean}) {
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState("");
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!open)return;
    const close=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};
    const key=(event:KeyboardEvent)=>{if(event.key==="Escape")setOpen(false);};
    document.addEventListener("pointerdown",close);
    document.addEventListener("keydown",key);
    return()=>{document.removeEventListener("pointerdown",close);document.removeEventListener("keydown",key);};
  },[open]);
  const selected=options.find(option=>option.value===value);
  const filtered=searchable&&query.trim()?options.filter(option=>option.label.toLocaleLowerCase("ru-RU").includes(query.trim().toLocaleLowerCase("ru-RU"))):options;
  return <div className="admin-select" ref={root}>
    <button type="button" className={`admin-select-trigger${open?" is-open":""}`} role="combobox" aria-expanded={open} aria-haspopup="listbox" onClick={()=>{setOpen(old=>!old);setQuery("");}}>
      <span className={selected?"":"is-placeholder"}>{selected?.label??placeholder}</span><ChevronRight size={16} className="admin-select-chevron"/>
    </button>
    {open&&<div className="admin-select-menu" role="listbox">
      {searchable&&<input className="admin-select-search" autoFocus value={query} onChange={event=>setQuery(event.target.value)} placeholder="Найти в списке…"/>}
      <div className="admin-select-options">
        {filtered.length?filtered.map(option=><button type="button" role="option" aria-selected={option.value===value} key={option.value} className={`admin-select-option${option.value===value?" is-selected":""}`} onClick={()=>{onChange(option.value);setOpen(false);setQuery("");}}>{option.label}{option.value===value&&<span>✓</span>}</button>):<p className="admin-select-empty">Ничего не найдено</p>}
      </div>
    </div>}
  </div>;
}

const sanitizeTelegramHtml = (value: string) => {
  const parsed = new DOMParser().parseFromString(`<div>${value}</div>`, "text/html");
  const root = parsed.body.firstElementChild;
  if (!root) return "";
  const allowed = new Set(["B", "STRONG", "I", "EM", "U", "INS", "S", "STRIKE", "DEL", "CODE", "PRE", "A"]);
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const render = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escape(node.textContent || "");
    if (!(node instanceof Element)) return "";
    if (node.tagName === "BR") return "\n";
    const children = Array.from(node.childNodes).map(render).join("");
    if (node.tagName === "DIV" || node.tagName === "P") return children + "\n";
    if (!allowed.has(node.tagName)) return children;
    if (node.tagName === "A") {
      const href = node.getAttribute("href") || "";
      if (!/^(https?:|mailto:|tel:)/i.test(href)) return children;
      return `<a href="${href.replace(/&/g, "&amp;").replace(/\"/g, "&quot;")}">${children}</a>`;
    }
    const tag = ({ STRONG: "b", EM: "i", INS: "u", STRIKE: "s", DEL: "s" } as Record<string, string>)[node.tagName] || node.tagName.toLowerCase();
    return `<${tag}>${children}</${tag}>`;
  };
  return Array.from(root.childNodes).map(render).join("");
};
const telegramHtmlToText = (value: string) => {
  const parsed = new DOMParser().parseFromString(value, "text/html");
  return parsed.body.textContent || "";
};
const broadcastCampaignContent = (value: string): { text: string; imagePath: string | null } => {
  try { const parsed=JSON.parse(value); if(parsed?.version===2&&typeof parsed.text==="string") return {text:parsed.text,imagePath:typeof parsed.imagePath==="string"?parsed.imagePath:null}; } catch { /* Legacy campaign. */ }
  return {text:value,imagePath:null};
};
const avatarUrl=(file:string)=>`${import.meta.env.BASE_URL}avatars/${file}.webp`;
const supplierAvatarFile=(name:string)=>{const n=name.toLowerCase();if(n.includes("роман"))return "supplier_roman";if(n.includes("вениамин"))return "supplier_veniamin";if(n.includes("елен"))return "supplier_elena";return "owner";};
const reviewAvatarFile=(author:string)=>{const n=author.trim().toLowerCase();if(/аноним|скрыт|без имени/.test(n))return "anonymous_user";if(/^(аринка|арина|анна|мария|елена|ольга|виктория|екатерина|дарья|наталья|юлия|ирина|светлана|ксения|полина|валерия|татьяна|настя|анастасия|алина|алиса|диана|вероника|софия|софья|милана|карина|лиза|елизавета|людмила|марина|галина|варвара|злата|кристина|таисия|вета)(\s|$)/.test(n))return "review_woman";return "review_man";};

export default function App() {
  const [tab, setTab] = useState<Tab>("home");
  const [page, setPage] = useState<Page>("root");
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [packages, setPackages] = useState<PackageItem[]>([]);
  const [historicalReviews, setHistoricalReviews] = useState<Review[]>([]);
  const [chosen, setChosen] = useState<Supplier | null>(null);
  const [selectedPartnerOffer, setSelectedPartnerOffer] = useState<any | null>(null);
  const [selectedPackage, setSelectedPackage] = useState<number | null>(null);
  const [toast, setToast] = useState("");
  const [dbStatus, setDbStatus] = useState<"checking" | "connected" | "error" | "missing">("checking");
  const [dbError, setDbError] = useState("");
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogRefreshKey, setCatalogRefreshKey] = useState(0);
  const [authStatus, setAuthStatus] = useState<"checking" | "authenticated" | "unavailable" | "error">("checking");
  const [authName, setAuthName] = useState("");
  const [authRole, setAuthRole] = useState<"owner" | "customer" | null>(null);
  const [authError, setAuthError] = useState("");
  const [authRetryKey, setAuthRetryKey] = useState(0);
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderNotice, setOrderNotice] = useState("");
  const orderKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const pendingOrderKeysStorage = "t2giga_pending_order_keys_v1";

  useEffect(() => {
    let active = true;
    setAuthStatus("checking");
    setAuthError("");
    async function authenticateTelegram() {
      const webApp = window.Telegram?.WebApp;
      if (!webApp?.initData) {
        if (active) setAuthStatus("unavailable");
        return;
      }
      webApp.ready();
      webApp.expand();
      if (!supabase) {
        if (active) { setAuthStatus("error"); setAuthError("Нет подключения к Supabase."); }
        return;
      }
      try {
        const { data, error } = await supabase.functions.invoke("telegram-auth", {
          body: { initData: webApp.initData },
        });
        if (error) throw error;
        if (!data?.token_hash) throw new Error(data?.error || "Сервер не вернул токен авторизации.");
        const { error: sessionError } = await supabase.auth.verifyOtp({
          token_hash: data.token_hash,
          type: "magiclink",
        });
        if (sessionError) throw sessionError;
        const { data: userData, error: userError } = await supabase.auth.getUser();
        if (userError || !userData.user) throw userError || new Error("Не удалось получить пользователя.");
        const { data: profile, error: profileError } = await supabase
          .from("profiles").select("role").eq("id", userData.user.id).single();
        if (profileError) throw profileError;
        if (active) {
          setAuthName(data.display_name || "Пользователь Telegram");
          setAuthRole(profile.role === "owner" ? "owner" : "customer");
          setAuthStatus("authenticated");
        }
      } catch (error) {
        if (active) {
          const detail = error instanceof Error ? error.message : "";
          console.error("Telegram authentication failed.");
          setAuthError(/устарела|заново|войдите/i.test(detail)
            ? "Сессия Telegram устарела. Закройте мини-приложение и откройте его снова через бота @T2_Giga."
            : "Не удалось войти через Telegram. Проверьте подключение и повторите вход.");
          setAuthStatus("error");
        }
      }
    }
    void authenticateTelegram();
    return () => { active = false; };
  }, [authRetryKey]);

  useEffect(() => {
    if (!supabase) {
      setDbStatus("missing");
      setDbError("Не заданы VITE_SUPABASE_URL или VITE_SUPABASE_ANON_KEY в настройках сборки GitHub.");
      setCatalogLoading(false);
      return;
    }
    let active = true;
    async function loadCatalog() {
      try {
      const [supplierRes, packageRes, priceRes, stockRes, reviewRes] = await Promise.all([
        supabase!.from("suppliers").select("id,public_number,name,description,sort_order,is_active,restock_day_of_month").eq("is_active", true).order("sort_order"),
        supabase!.from("package_catalog").select("id,public_number,gigabytes,sort_order,is_active").eq("is_active", true).order("sort_order"),
        supabase!.from("supplier_prices").select("supplier_id,package_id,price_kopecks,is_active").eq("is_active", true),
        supabase!.from("supplier_stock").select("supplier_id,available_gb"),
        supabase!.from("historical_reviews").select("author,review_date,package_label,body,supplier_id").eq("is_published", true).order("source_order").limit(3)
      ]);
      if (!active) return;
      const failedQueries = [
        ["suppliers", supplierRes.error],
        ["package_catalog", packageRes.error],
        ["supplier_prices", priceRes.error],
        ["supplier_stock", stockRes.error],
        ["historical_reviews", reviewRes.error]
      ].filter((entry): entry is [string, NonNullable<typeof entry[1]>] => Boolean(entry[1]));
      if (failedQueries.length) {
        setDbError("Не удалось загрузить данные каталога. Попробуйте обновить страницу.");
        setDbStatus("error");
        return;
      }
      const packageRows = packageRes.data ?? [];
      const packageById = new Map<string, number>(packageRows.map((p: any) => [p.id, p.gigabytes] as [string, number]));
      const pricesBySupplier = new Map<string, Record<number, number>>();
      for (const price of priceRes.data ?? []) {
        const gb = packageById.get(price.package_id);
        if (gb !== undefined) {
          const prices = pricesBySupplier.get(price.supplier_id) ?? {};
          prices[gb] = price.price_kopecks / 100;
          pricesBySupplier.set(price.supplier_id, prices);
        }
      }
      const stockBySupplier = new Map<string, number>((stockRes.data ?? []).map((s: any) => [s.supplier_id, s.available_gb] as [string, number]));
      const loadedSuppliers: Supplier[] = (supplierRes.data ?? []).map((s: any) => ({
        id: s.id,
        publicNumber: s.public_number,
        name: s.name,
        role: s.description || "Поставщик",
        stock: stockBySupplier.get(s.id) ?? 0,
        avatar: s.name.trim().charAt(0).toUpperCase(),
        prices: pricesBySupplier.get(s.id) ?? {},
        restockDay: s.restock_day_of_month ?? null
      }));
      setDbError("");
      setSuppliers(loadedSuppliers);
      setPackages(packageRows.map((p: any) => ({ id: p.id, gb: p.gigabytes, publicNumber: p.public_number })));
      setHistoricalReviews((reviewRes.data ?? []) as Review[]);
      setChosen(loadedSuppliers[0] ?? null);
      setDbStatus("connected");
      } catch (error) {
        if (active) {
          const message = error instanceof Error ? "внутренняя ошибка" : String(error || "Неизвестная ошибка");
          setDbError("Не удалось загрузить каталог: " + message);
          setDbStatus("error");
        }
      } finally {
        if (active) setCatalogLoading(false);
      }
    }
    setCatalogLoading(true);
    void loadCatalog();
    return () => { active = false; };
  }, [catalogRefreshKey]);

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2200);
  };
  const goTab = (next: Tab) => { setTab(next); setPage("root"); setSelectedPackage(null); setSelectedPartnerOffer(null); };
  const buySupplier = (supplier: Supplier, gb?: number) => { setChosen(supplier); setSelectedPackage(gb ?? null); setOrderNotice(""); orderKeyRef.current = null; setPage("buy"); setTab("shop"); };
  const selectPackage = (gb: number) => { setSelectedPackage(gb); setOrderNotice(""); };
  const createOrder = async (promoCode: string, expectedAmountKopecks: number) => {
    if (!supabase || !chosen || selectedPackage === null || orderBusy) return;
    if (authStatus !== "authenticated") { notify("Откройте мини-приложение через Telegram и дождитесь входа."); return; }
    const selected = packages.find((item) => item.gb === selectedPackage);
    if (!selected) { notify("Выбранный пакет не найден. Обновите каталог."); return; }
    setOrderBusy(true); setOrderNotice("");
    let orderSubmissionStarted = false;
    try {
      const { data: userResult, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;
      if (!userResult.user) throw new Error("Не удалось определить аккаунт. Повторите вход через Telegram.");
      const signature = `${userResult.user.id}:${chosen.id}:${selected.id}:${promoCode.trim().toUpperCase()}:${expectedAmountKopecks}`;
      let savedKeys: Record<string, string> = {};
      try {
        const raw = window.localStorage.getItem(pendingOrderKeysStorage);
        if (raw) savedKeys = JSON.parse(raw) as Record<string, string>;
      } catch { savedKeys = {}; }
      if (!orderKeyRef.current || orderKeyRef.current.signature !== signature) {
        orderKeyRef.current = { signature, key: savedKeys[signature] || crypto.randomUUID() };
      }
      savedKeys[signature] = orderKeyRef.current.key;
      try { window.localStorage.setItem(pendingOrderKeysStorage, JSON.stringify(savedKeys)); } catch { /* Continue with the in-memory key if storage is unavailable. */ }
      orderSubmissionStarted = true;
      const { data, error } = await supabase.rpc("create_order_with_promo", {
        p_supplier_id: chosen.id,
        p_package_id: selected.id,
        p_idempotency_key: orderKeyRef.current.key,
        p_promo_code: promoCode.trim() || null,
        p_expected_amount_kopecks: expectedAmountKopecks,
      });
      if (error) throw error;
      const orderId = String(data);
      // Alert the owner after the order transaction succeeds; the server verifies ownership and deduplicates by order ID.
      let ownerAlertResult = await supabase.functions.invoke("notify-owner-new-order", {
        body: { orderId },
      });
      for (let attempt = 0; attempt < 1; attempt += 1) {
        const delivery = ownerAlertResult.data as { owner_delivery?: string; buyer_delivery?: string } | null;
        const needsRetry = Boolean(ownerAlertResult.error)
          || delivery?.owner_delivery === "failed"
          || delivery?.buyer_delivery === "failed";
        if (!needsRetry) break;
        await new Promise((resolve) => setTimeout(resolve, 1200));
        ownerAlertResult = await supabase.functions.invoke("notify-owner-new-order", {
          body: { orderId },
        });
      }
      if (ownerAlertResult.error) console.error("Owner new-order Telegram alert failed.");
      const { data: createdOrder, error: numberError } = await supabase.from("orders").select("public_number,amount_kopecks,discount_kopecks").eq("id", orderId).single();
      try {
        const raw = window.localStorage.getItem(pendingOrderKeysStorage);
        const savedKeys = raw ? JSON.parse(raw) as Record<string, string> : {};
        if (savedKeys[signature] === orderKeyRef.current?.key) {
          delete savedKeys[signature];
          window.localStorage.setItem(pendingOrderKeysStorage, JSON.stringify(savedKeys));
        }
      } catch { /* A stale key is harmless: the RPC will return the same order on retry. */ }
      orderKeyRef.current = null;
      if (numberError || !createdOrder) {
        setOrderNotice("Заказ создан и зарезервирован до обработки владельцем. Короткий номер пока не загрузился — откройте «Мои заказы» чуть позже.");
      } else {
        setOrderNotice(`Заказ создан. Номер: ${publicId("ORD", createdOrder.public_number)}. К оплате: ${money(createdOrder.amount_kopecks / 100)}${createdOrder.discount_kopecks > 0 ? ` (скидка ${money(createdOrder.discount_kopecks / 100)})` : ""}. Остаток зарезервирован до обработки заказа владельцем. Ожидайте уведомления о подтверждении и инструкций по оплате.`);
      }
      notify("Заказ успешно создан");
    } catch (error) {
      const message = error instanceof Error ? "внутренняя ошибка" : "Не удалось создать заказ.";
      const uncertain = error instanceof TypeError || /failed to fetch|network|fetch|timeout|timed out|connection|соединени|сеть/i.test(message);
      setOrderNotice(uncertain
        ? orderSubmissionStarted
          ? `Не удалось проверить результат оформления: ${message} Проверьте раздел «Мои заказы» перед повторной попыткой. Ключ запроса сохранён для безопасного повтора.`
          : `Нет соединения с интернетом: ${message} Заказ не отправлялся. Восстановите соединение и повторите оформление.`
        : `Заказ не создан: ${message}`);
    } finally { setOrderBusy(false); }
  };
  const content = useMemo(() => {
    if (page === "supplier" && chosen) return <SupplierProfile supplier={chosen} packages={packages} />;
    if (page === "package" && selectedPackage !== null) return <PackageSuppliersPage gb={selectedPackage} suppliers={suppliers} onBuy={(supplier) => buySupplier(supplier, selectedPackage)} />;
    if (page === "buy" && chosen) return <BuyPage supplier={chosen} packages={packages} selected={selectedPackage} setSelected={selectPackage} onOrder={createOrder} busy={orderBusy} notice={orderNotice} />;
    if (page === "partner-offer" && selectedPartnerOffer) return <PartnerOfferDetailPage offer={selectedPartnerOffer} authenticated={authStatus === "authenticated"} onBack={() => { setPage("root"); setTab("actions"); setSelectedPartnerOffer(null); }} />;
    if (page === "event") return <NewYearEventPage />;
    if (page === "help") return <HelpPage />;
    if (page === "privacy") return <LegalPage kind="privacy" />;
    if (page === "terms") return <LegalPage kind="terms" />;
    if (page === "reviews") return <ReviewsPage suppliers={suppliers} />;
    if (page === "log") return <LogPage />;
    if (page === "orders") return <OrdersPage suppliers={suppliers} authenticated={authStatus === "authenticated"} />;
    if (page === "promos") return <PersonalPromosPage authenticated={authStatus === "authenticated"} />;
    if (page === "notifications") return <NotificationsPage authenticated={authStatus === "authenticated"} />;
    if (page === "savings-pot") return <SavingsPotPage authenticated={authStatus === "authenticated"} isOwner={authRole === "owner"} />;
    if (page === "admin") return authRole === "owner"
      ? <AdminPage suppliers={suppliers} packages={packages} />
      : <EmptyPage title="Доступ запрещён" text="Панель владельца доступна только аккаунту с ролью owner." />;
    if (tab === "profile") return <ProfilePage open={setPage} authenticated={authStatus === "authenticated"} authName={authName} />;
    if (tab === "home") return <HomePage suppliers={suppliers} reviews={historicalReviews} loading={catalogLoading} />;
    if (tab === "shop") return <ShopPage suppliers={suppliers} packages={packages} loading={catalogLoading} onSelectPackage={(gb) => { setSelectedPackage(gb); setPage("package"); }} />;
    if (tab === "suppliers") return <SuppliersPage suppliers={suppliers} loading={catalogLoading} onOpen={(s) => { setChosen(s); setPage("supplier"); }} />;
    if (tab === "actions") return <ActionsPage authenticated={authStatus === "authenticated"} onOpenEvent={() => setPage("event")} onOpenSavingsPot={() => setPage("savings-pot")} onOpenPartnerOffer={(offer) => { setSelectedPartnerOffer(offer); setPage("partner-offer"); }} />;
    return <MorePage open={setPage} isOwner={authRole === "owner"} />;
  }, [page, tab, chosen, selectedPackage, selectedPartnerOffer, suppliers, packages, historicalReviews, catalogLoading, authRole, authStatus, orderBusy, orderNotice]);

  return <div className="app-shell">
    <header className="topbar">
      <button className="brand" onClick={() => goTab("home")} aria-label="На главную"><img className="brand-logo" src={`${import.meta.env.BASE_URL}logo.webp`} alt="T2 Giga" /></button>
      <span className="online-pill"><i /> {dbStatus === "connected" ? "База доступна" : dbStatus === "checking" ? "Проверка БД" : dbStatus === "error" ? "БД недоступна" : "Нет подключения"}</span>
      <span className="online-pill auth-pill">{authStatus === "authenticated" ? authName : authStatus === "checking" ? "Вход выполняется…" : authStatus === "unavailable" ? "Откройте через Telegram" : "Ошибка входа"}</span>
    </header>
    {dbStatus === "error" || dbStatus === "missing" ? <div className="db-error" role="alert"><b>Диагностика подключения к БД</b><span>{dbError || "Неизвестная ошибка подключения."}</span>{dbStatus === "error" && <button className="button button-outline small" onClick={() => setCatalogRefreshKey(value => value + 1)}>Повторить загрузку</button>}</div> : null}
    {authStatus === "error" ? <div className="db-error" role="alert"><b>Ошибка авторизации Telegram</b><span>{/устарела|заново|войдите/i.test(authError) ? "Сессия Telegram устарела. Закройте мини-приложение и откройте его снова через бота @T2_Giga." : authError}</span><button className="button button-outline small" onClick={() => setAuthRetryKey(value => value + 1)}>Повторить вход</button></div> : null}
    <main className="main-content">
      {page !== "root" && page !== "partner-offer" && <button className="back-button" onClick={() => setPage("root")}><ArrowLeft size={16}/> Назад</button>}
      {content}
      <footer className="footer"><a className="footer-telegram" href="https://t.me/T2_Giga" target="_blank" rel="noreferrer" aria-label="Телеграм"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21.8 4.2 18.5 20c-.25 1.12-.92 1.4-1.86.87l-5.15-3.8-2.49 2.4c-.28.28-.52.52-1.07.52l.37-5.24 9.53-8.61c.41-.37-.09-.57-.63-.2L5.42 13.4.35 11.81c-1.1-.34-1.12-1.1.23-1.62L20.4 2.6c.91-.34 1.7.22 1.4 1.6Z"/></svg><span>Телеграм</span></a><small className="footer-copyright">"T2 Giga" © 2025</small></footer>
    </main>
    <nav className="bottom-nav">
      <NavItem active={tab==="home"} icon={<Home/>} label="Главная" onClick={() => goTab("home")}/>
      <NavItem active={tab==="shop"} icon={<ShoppingBag/>} label="Магазин" onClick={() => goTab("shop")}/>
      <NavItem active={tab==="suppliers"} icon={<Users/>} label="Поставщики" onClick={() => goTab("suppliers")}/>
      <NavItem active={tab==="actions"} icon={<Percent/>} label="Акции" onClick={() => goTab("actions")}/>
      <NavItem active={tab==="profile"} icon={<UserRound/>} label="Профиль" onClick={() => goTab("profile")}/>
      <NavItem active={tab==="more"} icon={<Menu/>} label="Ещё" onClick={() => goTab("more")}/>
    </nav>
    {toast && <div className="toast">{toast}</div>}
  </div>;
}

function NavItem({active, icon, label, onClick}:{active:boolean;icon:React.ReactNode;label:string;onClick:()=>void}) {
  return <button className={`nav-item ${active?"active":""}`} onClick={onClick}>{icon}<span>{label}</span></button>;
}
function SectionTitle({eyebrow,title,description}:{eyebrow?:string;title:string;description?:string}) {
  return <div className="section-title">{eyebrow && <span className="eyebrow">{eyebrow}</span>}<h1>{title}</h1>{description && <p>{description}</p>}</div>;
}
function EmptyCatalog({loading}:{loading:boolean}) {
  return <div className="empty-panel"><ShoppingBag/><b>{loading ? "Загружаем каталог…" : "Каталог пока пуст"}</b><span>{loading ? "Получаем актуальные предложения из базы данных." : "Поставщики и предложения появятся здесь после публикации владельцем."}</span></div>;
}
function HomePage({suppliers,reviews,loading}:{suppliers:Supplier[];reviews:Review[];loading:boolean}) {
 const features=[
  {icon:<Wifi/>,title:"Большой выбор",text:"Выбирай пакет от 1 до 30 ГБ – ровно столько, сколько нужно."},
  {icon:<Users/>,title:"Несколько поставщиков",text:"Выбирай подходящего продавца среди доступных предложений."},
  {icon:<Percent/>,title:"Выгодно",text:"Сравнивай цены и находи подходящий вариант."},
  {icon:<ShieldCheck/>,title:"Прозрачность",text:"Заранее видишь объём, стоимость и выбранного продавца."},
  {icon:<Zap/>,title:"Быстро и удобно",text:"Выбери пакет, оформи заявку – остальное обсудим лично."},
  {icon:<MessageCircle/>,title:"Поддержка",text:"Возникли вопросы? Напиши свой вопрос напрямую в Telegram."},
  {icon:<Star/>,title:"Честность",text:"Каждый заказ проверяется и обрабатывается вручную."},
  {icon:<BookOpen/>,title:"Возврат средств",text:"Если владелец отменит уже оплаченный заказ, оформим полный ручной возврат."},
  {icon:<History/>,title:"Реальные отзывы",text:"Читайте впечатления покупателей и знакомьтесь с их опытом."},
  {icon:<Bell/>,title:"Всё под контролем",text:"Следи за статусом заказа в личном кабинете и получай уведомления об изменениях."}
 ];
 const [featureIndex,setFeatureIndex]=useState(0);
 const [reviewIndex,setReviewIndex]=useState(0);
 const touchStart=useRef<number|null>(null);
 const reviewTouchStart=useRef<number|null>(null);
 const visibleReviews=reviews.slice(0,3);

 useEffect(()=>{
  if(visibleReviews.length<2)return;
  const timer=window.setInterval(()=>setReviewIndex(i=>(i+1)%visibleReviews.length),5500);
  return ()=>window.clearInterval(timer);
 },[visibleReviews.length]);
 const swipeStart=(e:React.TouchEvent)=>{touchStart.current=e.changedTouches[0]?.clientX??null;};
 const swipeEnd=(e:React.TouchEvent)=>{
  if(touchStart.current===null)return;
  const delta=e.changedTouches[0].clientX-touchStart.current;
  if(Math.abs(delta)>45)setFeatureIndex(i=>(i+(delta<0?1:-1)+features.length)%features.length);
  touchStart.current=null;
 };
 const reviewSwipeStart=(e:React.TouchEvent)=>{reviewTouchStart.current=e.changedTouches[0]?.clientX??null;};
 const reviewSwipeEnd=(e:React.TouchEvent)=>{
  if(reviewTouchStart.current===null)return;
  const delta=e.changedTouches[0].clientX-reviewTouchStart.current;
  if(Math.abs(delta)>45&&visibleReviews.length>1)setReviewIndex(i=>(i+(delta<0?1:-1)+visibleReviews.length)%visibleReviews.length);
  reviewTouchStart.current=null;
 };
 return <div className="home-modern">
  <section className="home-brand-hero">
   <h1>T2 Giga</h1>
   <p>Интернет, который объединяет.</p>
  </section>
  <section className="home-section home-benefits">
   <div className="home-section-heading"><h2>Преимущества</h2></div>
   <div className="home-feature-carousel" onTouchStart={swipeStart} onTouchEnd={swipeEnd}>
    <article className="home-feature-tile" key={featureIndex}>
     <span className="home-feature-icon">{features[featureIndex].icon}</span>
     <div className="home-feature-copy"><b>{features[featureIndex].title}</b><span>{features[featureIndex].text}</span></div>
    </article>
    <div className="home-feature-pagination" aria-label={`Преимущество ${featureIndex+1} из ${features.length}`}><span>{String(featureIndex+1).padStart(2,"0")} <i>/</i> {String(features.length).padStart(2,"0")}</span><div><i style={{width:`${((featureIndex+1)/features.length)*100}%`}}/></div></div>
   </div>
  </section>
  <section className="home-section home-reviews">
   <div className="home-section-heading"><h2>Что говорят покупатели</h2></div>
   {visibleReviews.length?<div className="home-review-carousel" onTouchStart={reviewSwipeStart} onTouchEnd={reviewSwipeEnd}><article className="home-review-card" key={reviewIndex}>
    <div className="home-review-stars">★★★★★</div>
    <p>{visibleReviews[reviewIndex]?.body}</p>
    <div className="home-review-author"><img loading="lazy" decoding="async" className="home-review-avatar" src={avatarUrl(reviewAvatarFile(visibleReviews[reviewIndex]?.author||""))} alt="Аватар покупателя"/><div><b>{visibleReviews[reviewIndex]?.author}</b><span>{visibleReviews[reviewIndex]?.package_label}</span></div><small>{visibleReviews[reviewIndex]?.review_date}</small></div>
   </article></div>:<div className="home-review-card"><p>{loading?"Загружаем отзывы…":"Отзывы покупателей скоро появятся здесь."}</p></div>}
  </section>
  <section className="home-section home-team">
   <div className="home-section-heading"><h2>Поставщики</h2></div>
   {suppliers.length?<div className="home-supplier-grid">{suppliers.map((s,i)=><article className="home-supplier-card" key={s.id}><img loading="lazy" decoding="async" className={"home-supplier-avatar home-supplier-avatar-"+(i%4)} src={avatarUrl(supplierAvatarFile(s.name))} alt={`Аватар ${s.name}`}/><div><b>{s.name}</b><span>{s.role}</span></div></article>)}</div>:<EmptyCatalog loading={loading}/>}
  </section>
 </div>;
}
function Feature({icon,title,text}:{icon:React.ReactNode;title:string;text:string}) {return <article className="feature-card"><div className="feature-icon">{icon}</div><h3>{title}</h3><p>{text}</p></article>}
function SupplierCard({supplier:s,onClick}:{supplier:Supplier;onClick:()=>void}) {
  return <button className="supplier-card" onClick={onClick}><img loading="lazy" decoding="async" className="avatar supplier-list-avatar" src={avatarUrl(supplierAvatarFile(s.name))} alt={`Аватар ${s.name}`}/><div className="supplier-info"><b>{s.name}</b><span>{s.role}</span></div><div className="stock"><b>{s.stock} ГБ</b><span>доступно</span></div><ChevronRight className="card-arrow"/></button>;
}
function SuppliersPage({suppliers,loading,onOpen}:{suppliers:Supplier[];loading:boolean;onOpen:(s:Supplier)=>void}) {
  const totalStock=suppliers.reduce((sum,s)=>sum+s.stock,0);
  const [clock,setClock]=useState(Date.now());
  useEffect(()=>{const timer=window.setInterval(()=>setClock(Date.now()),60000);return ()=>window.clearInterval(timer);},[]);
  const restockDates=suppliers.map(s=>{
    if(!s.restockDay)return null;
    const now=new Date(clock);
    const makeDate=(year:number,month:number)=>new Date(year,month,Math.min(s.restockDay??1,new Date(year,month+1,0).getDate()),0,0,0,0);
    let target=makeDate(now.getFullYear(),now.getMonth());
    if(target.getTime()<=clock)target=makeDate(now.getFullYear(),now.getMonth()+1);
    return target.getTime();
  }).filter((value):value is number=>value!==null&&value>clock);
  const nearest=restockDates.length?Math.min(...restockDates):clock;
  const remaining=Math.max(0,nearest-clock);
  const days=Math.floor(remaining/86400000);
  const hours=Math.floor((remaining%86400000)/3600000);
  const minutes=Math.floor((remaining%3600000)/60000);
  return <><SectionTitle eyebrow="ИНФОРМАЦИЯ" title="Поставщики" description="Информация о продавцах, доступных объёмах и статистике."/>
  <div className="metric-grid suppliers-metrics"><Metric label="Поставщиков" value={String(suppliers.length)}/><Metric label="Доступно всего" value={`${totalStock} ГБ`}/></div>
  {suppliers.length ? <div className="supplier-list">{suppliers.map(s=><div className="supplier-row" key={s.id}><SupplierCard supplier={s} onClick={()=>onOpen(s)}/></div>)}</div> : <EmptyCatalog loading={loading}/>}
  <section className="restock-section">
    <div className="restock-machine">
      <div className="restock-machine-top"><span className="restock-machine-light"/><span>ДО ПОПОЛНЕНИЯ</span><Clock3 size={17}/></div>
      <div className="restock-countdown" aria-label={restockDates.length?`Осталось ${days} дней, ${hours} часов, ${minutes} минут`:"Дата пополнения не задана"}>
        <div className="restock-time-unit"><strong>{String(days).padStart(2,"0")}</strong><span>дней</span></div>
        <b className="restock-time-separator">:</b>
        <div className="restock-time-unit"><strong>{String(hours).padStart(2,"0")}</strong><span>часов</span></div>
        <b className="restock-time-separator">:</b>
        <div className="restock-time-unit"><strong>{String(minutes).padStart(2,"0")}</strong><span>минут</span></div>
      </div>
      {!restockDates.length&&<p className="hint restock-no-date">Дата следующего обновления пока не указана.</p>}
      <svg className="restock-truck-art" viewBox="0 0 440 180" aria-hidden="true">
        <path d="M24 128h392" fill="none" stroke="#a7fc00" strokeWidth="3" strokeLinecap="round" opacity=".45"/>
        <path d="M55 48h214a9 9 0 0 1 9 9v68H55z" fill="#a7fc00" fillOpacity=".12" stroke="#a7fc00" strokeWidth="3"/>
        <path d="M278 78h73l40 39v8H278z" fill="#a7fc00" fillOpacity=".16" stroke="#a7fc00" strokeWidth="3" strokeLinejoin="round"/>
        <path d="M294 88h49l25 27h-74z" fill="#b6ff35" fillOpacity=".22" stroke="#b6ff35" strokeWidth="2"/>
        <path d="M68 64h188M68 77h145M68 90h168" stroke="#b6ff35" strokeWidth="2" strokeLinecap="round" opacity=".45"/>
        <path d="M32 117h23M391 117h18" stroke="#b6ff35" strokeWidth="5" strokeLinecap="round"/>
        <circle cx="112" cy="128" r="20" fill="#080b06" stroke="#a7fc00" strokeWidth="4"/>
        <circle cx="112" cy="128" r="7" fill="#b6ff35"/>
        <circle cx="345" cy="128" r="20" fill="#080b06" stroke="#a7fc00" strokeWidth="4"/>
        <circle cx="345" cy="128" r="7" fill="#b6ff35"/>
        <path d="M30 117h25M366 117h25" stroke="#a7fc00" strokeWidth="3" strokeLinecap="round"/>
      </svg>
    </div>
  </section></>;
}
function ShopPage({suppliers,packages,loading,onSelectPackage}:{suppliers:Supplier[];packages:PackageItem[];loading:boolean;onSelectPackage:(gb:number)=>void}) {
  return <><SectionTitle eyebrow="КАТАЛОГ ТОВАРОВ" title="Магазин" description="Выберите нужный объём гигабайтов."/>
    {packages.length ? <div className="product-grid">{packages.map(p=>{
      const offers=suppliers.filter(s=>p.gb<=s.stock&&s.prices[p.gb]!==undefined);
      const minPrice=offers.length ? Math.min(...offers.map(s=>s.prices[p.gb])) : null;
      return <button type="button" className="product-card product-card-button" key={p.id} onClick={()=>onSelectPackage(p.gb)}>
        <div className="product-visual"><ShoppingBag size={30}/><span>{p.gb} ГБ</span></div>
        <div className="product-details"><span className="eyebrow">ПАКЕТ ИНТЕРНЕТА</span>{minPrice!==null&&<strong className="product-price">от {money(minPrice)}</strong>}</div>
      </button>;
    })}</div> : <EmptyCatalog loading={loading}/>}</>;
}
function PackageSuppliersPage({gb,suppliers,onBuy}:{gb:number;suppliers:Supplier[];onBuy:(s:Supplier)=>void}) {
 const offers=suppliers.filter(s=>gb<=s.stock&&s.prices[gb]!==undefined).sort((a,b)=>a.prices[gb]-b.prices[gb]);
 return <><SectionTitle eyebrow="ПРЕДЛОЖЕНИЯ ПРОДАВЦОВ" title={`${gb} ГБ`}/>
 {offers.length ? <div className="admin-order-list">{offers.map(s=><article className="package-offer" key={s.id}>
   <div className="package-offer-info"><strong className="package-offer-price">{money(s.prices[gb])}</strong><b>{s.name}</b><span>{s.role}</span></div>   <button className="button button-outline package-offer-buy" onClick={()=>onBuy(s)}>Купить</button>
 </article>)}</div> : <EmptyCatalog loading={false}/>}
 </>;
}
function SupplierProfile({supplier:s,packages}:{supplier:Supplier;packages:PackageItem[]}) {
 const [published,setPublished]=useState<any[]>([]);
 const [loading,setLoading]=useState(true);
 const [reviewsError,setReviewsError]=useState("");
 const [refreshKey,setRefreshKey]=useState(0);
 const [oldReviews,setOldReviews]=useState<Review[]>([]);
 useEffect(()=>{
  let active=true;
  async function load(){
   setLoading(true);setReviewsError("");
   try{
    if(!supabase)throw new Error("Нет подключения к базе данных.");
    const [reviewResult,historyResult]=await Promise.all([
     supabase.from("reviews").select("id,rating,body,author_name,is_anonymous,created_at,deal_outcome,order:orders!reviews_order_customer_supplier_fkey(gigabytes)").eq("supplier_id",s.id).eq("is_published",true).order("created_at",{ascending:false}).limit(100),
     supabase.from("historical_reviews").select("author,review_date,package_label,body,supplier_id").eq("is_published",true).eq("supplier_id",s.id).order("source_order")
    ]);
    if(reviewResult.error)throw reviewResult.error;
    if(historyResult.error)throw historyResult.error;
    const enriched=(reviewResult.data??[]).map((review:any)=>({...review,gigabytes:review.order?.gigabytes??null}));
    if(active){setPublished(enriched);setOldReviews((historyResult.data??[]) as Review[]);}
   }catch(error){
    if(active)setReviewsError("Не удалось загрузить отзывы: "+("внутренняя ошибка"));
   }finally{if(active)setLoading(false);}
  }
  void load();
  return ()=>{active=false;};
 },[s.id,refreshKey]);
 const ratedReviews=published.filter(r=>!["not_agreed","not_contacted"].includes(r.deal_outcome??"completed"));
 const ratings=[...ratedReviews.map(r=>Number(r.rating)),...oldReviews.map(()=>5)];
 const ratingCount=ratings.length;
 const average=ratingCount?ratings.reduce((sum,n)=>sum+n,0)/ratingCount:0;
 const ratingStars=Array.from({length:5},(_,i)=>{const fill=Math.max(0,Math.min(100,(average-i)*100));return <span className="rating-star" key={i} style={{background:`linear-gradient(90deg,#f5c542 ${fill}%,#51421f ${fill}%)`}}>★</span>;});
 const ReviewCard=({r,author,avatar,date,stars,packageLabel,supplierLabel}:{r:any;author:string;avatar:string;date:string;stars:React.ReactNode;packageLabel:string;supplierLabel:string})=><article className="review"><div className="review-person"><img loading="lazy" decoding="async" className="review-page-avatar" src={avatarUrl(avatar)} alt={author}/><div className="review-person-meta"><b>{author}</b><small>{date}</small></div></div><div className="review-details"><div className="review-product-row">{stars}<span className="review-package">{packageLabel}</span></div><div className="review-supplier">Продавец: {supplierLabel}</div></div><p>{r.body}</p></article>;
 const ratedPublished=published.filter(r=>!["not_agreed","not_contacted"].includes(r.deal_outcome??"completed"));
 const unratedPublished=published.filter(r=>["not_agreed","not_contacted"].includes(r.deal_outcome));
 return <div className="supplier-profile-page">
  <img loading="lazy" decoding="async" className="supplier-profile-cover" src={avatarUrl(supplierAvatarFile(s.name))} alt={`Аватар ${s.name}`}/>
  <div className="supplier-profile-heading"><h1>{s.name}</h1><p>{s.role}</p></div>
  <section className="supplier-rating-panel"><div className="supplier-rating-content"><span className="supplier-rating-label">Рейтинг</span><div className="supplier-rating-value"><strong>{ratingCount?average.toFixed(1).replace(".",","):"—"}</strong><div className="supplier-rating-stars">{ratingStars}</div></div><small>{ratingCount?`на основании ${ratingCount} отзывов`:"Пока нет оценок"}</small></div></section>
  <div className="supplier-profile-stock"><span>Доступный остаток</span><b>{s.stock} ГБ</b></div>
  <div className="section-heading"><h2>Доступность по пакетам</h2></div>
  <div className="supplier-package-grid">{packages.map(p=>{const isAvailable=p.gb<=s.stock&&s.prices[p.gb]!==undefined;return <article className={`supplier-package-card ${isAvailable?"is-available":"is-unavailable"}`} key={p.id}><b>{p.gb} ГБ</b><span>{isAvailable?money(s.prices[p.gb]):"Недоступно"}</span></article>;})}</div>
  <div className="section-heading supplier-reviews-heading"><h2>Отзывы продавца</h2></div>
  <div className="review-list">
   {ratedPublished.map(r=><ReviewCard key={r.id} r={r} author={r.is_anonymous?"Анонимный покупатель":r.author_name||"Покупатель"} avatar={r.is_anonymous?"anonymous_user":reviewAvatarFile(r.author_name||"Покупатель")} date={new Date(r.created_at).toLocaleDateString("ru-RU")} stars={<span className="review-stars">{"★".repeat(Number(r.rating))}{"☆".repeat(5-Number(r.rating))}</span>} packageLabel={r.gigabytes?`${r.gigabytes} ГБ`:"Объём не указан"} supplierLabel={s.name}/>)}
   {oldReviews.map((r,i)=><ReviewCard key={`old-${i}`} r={r} author={r.author} avatar={reviewAvatarFile(r.author)} date={r.review_date} stars={<span className="review-stars">★★★★★</span>} packageLabel={r.package_label} supplierLabel={s.name}/>)}
   {loading&&<p className="hint">Загружаем отзывы…</p>}
   {reviewsError&&<div className="admin-message admin-error" role="alert">{reviewsError}<button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)}>Повторить загрузку</button></div>}
   {!loading&&!reviewsError&&!ratedPublished.length&&!oldReviews.length&&<div className="empty-panel"><Star/><b>Пока нет отзывов</b><span>Отзывы этого продавца появятся здесь после публикации.</span></div>}
  </div>
  {unratedPublished.length>0&&<><div className="section-heading supplier-reviews-heading"><h2>Отзывы без оценки</h2></div><div className="review-list">{unratedPublished.map(r=><ReviewCard key={r.id} r={r} author="Покупатель" avatar="anonymous_user" date={new Date(r.created_at).toLocaleDateString("ru-RU")} stars={<span className="review-stars">{"★".repeat(Number(r.rating))}{"☆".repeat(5-Number(r.rating))}</span>} packageLabel={r.gigabytes?`${r.gigabytes} ГБ`:"Объём не указан"} supplierLabel={s.name}/>)}</div></>}
 </div>;
}
function Metric({label,value}:{label:string;value:string}) {return <div className="metric"><span>{label}</span><b>{value}</b></div>}
function PackageList({supplier:s,packages}:{supplier:Supplier;packages:PackageItem[]}) {
  return <div className="package-list">{packages.map(p=><div className="package-row" key={p.id}><div><b>{p.gb} ГБ</b></div><strong>{s.prices[p.gb] === undefined ? "Нет цены" : money(s.prices[p.gb])}</strong></div>)}</div>;
}
function BuyPage({supplier:s,packages,selected,onOrder,busy,notice}:{supplier:Supplier;packages:PackageItem[];selected:number|null;setSelected:(v:number)=>void;onOrder:(code:string,expectedAmountKopecks:number)=>void;busy:boolean;notice:string}) {
 const [promoCode,setPromoCode]=useState("");
 const [promoState,setPromoState]=useState<"idle"|"checking"|"valid"|"invalid">("idle");
 const [promoMessage,setPromoMessage]=useState("");
 const [discounted,setDiscounted]=useState<number|null>(null);
 const [expectedAmountKopecks,setExpectedAmountKopecks]=useState<number|null>(null);
 const [checked,setChecked]=useState(false);
 const promoRequestRef=useRef(0);
 const selectedItem=packages.find(p=>p.gb===selected);
 const price=selected!==null?s.prices[selected]:undefined;
 const orderCreated=notice.startsWith("Заказ создан")||notice.startsWith("Заказ принят");
 const applyPromo=async(code=promoCode)=>{
  if(!code.trim()||!selectedItem||price===undefined||!supabase)return;
  const requestId=++promoRequestRef.current;
  const requestedCode=code.trim().toUpperCase();
  setChecked(false);
  setPromoState("checking");setPromoMessage("Проверяем промокод…");
  const {data,error}=await supabase.rpc("preview_order_promo",{p_supplier_id:s.id,p_package_id:selectedItem.id,p_promo_code:requestedCode});
  if(requestId!==promoRequestRef.current)return;
  if(error||!data?.valid){setPromoState("invalid");setDiscounted(null);setExpectedAmountKopecks(null);setPromoMessage(data?.message||"Промокод не подходит.");return;}
  setExpectedAmountKopecks(Number(data.amount_kopecks));setDiscounted(Number(data.amount_kopecks)/100);setPromoState("valid");setPromoMessage(`Скидка ${money(Number(data.discount_kopecks)/100)} применена. Подтвердите сумму ещё раз.`);
 };
 const clearPromo=()=>{promoRequestRef.current++;setChecked(false);setPromoCode("");setPromoState("idle");setDiscounted(null);setExpectedAmountKopecks(null);setPromoMessage("");};
 return <><SectionTitle eyebrow="ПОДТВЕРЖДЕНИЕ ЗАКАЗА" title="Ваш заказ"/>
  <div className="checkout-card">
   <div className="checkout-line"><span>Пакет</span><b>{selectedItem?selectedItem.gb+" ГБ":"—"}</b></div>
   <div className="checkout-line"><span>Продавец</span><b>{s.name}</b></div>
   <div className="checkout-line checkout-total"><span>Стоимость</span><div className="checkout-price">{discounted!==null&&<del>{money(price??0)}</del>}<strong>{money(discounted??price??0)}</strong></div></div>
  </div>
  {!orderCreated&&<><div className="checkout-info"><b>Обратите внимание</b><p>Гигабайты передаются на номер абонента T2. Для получения необходим тариф, поддерживающий услугу «Делитесь гигабайтами». Полученный пакет действует 7 дней. При необходимости срок можно продлить до 30 дней за дополнительную плату в личном кабинете T2.</p></div><label className="admin-field">Промокод<input className="admin-input" value={promoCode} onChange={e=>{promoRequestRef.current++;setChecked(false);setPromoCode(e.target.value.toUpperCase());setPromoState("idle");setDiscounted(null);setExpectedAmountKopecks(null);setPromoMessage("");}} maxLength={40} placeholder="Введите промокод"/></label>
   <div className="promo-apply-row"><button className="button button-outline" disabled={!promoCode.trim()||promoState==="checking"} onClick={()=>void applyPromo()}>{promoState==="checking"?"Проверяем…":"Применить промокод"}</button>{promoState!=="idle"&&<span className={promoState==="valid"?"promo-valid":"promo-invalid"}>{promoMessage}</span>}</div>
   <label className="check-row"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/><span>Подтверждаю выбранный пакет, продавца и итоговую стоимость.</span></label>
   <button className="button button-primary full" disabled={!selectedItem||price===undefined||!checked||busy||(promoCode.trim().length>0&&promoState!=="valid")} onClick={()=>onOrder(promoCode, promoCode.trim() ? (expectedAmountKopecks ?? 0) : Math.round((price ?? 0)*100))}>{busy?"Оформляем заказ…":"Подтвердить покупку"}</button>
  </>}
  {notice&&<div className="checkout-notice" role="status"><b>{notice}</b>{orderCreated&&<><p>Заказ создан и зарезервирован до обработки владельцем. Дождитесь подтверждения. После подтверждения инструкции по оплате появятся в разделе «Уведомления» и в сообщении от @T2Gigabot. Не переводите деньги до получения этих инструкций.</p><a className="telegram-link" href="https://t.me/T2Gigabot" target="_blank" rel="noreferrer">Открыть бота T2 Giga</a></>}</div>}
 </>;
}
function ActionsPage({onOpenEvent,onOpenSavingsPot,onOpenPartnerOffer,authenticated}:{onOpenEvent:()=>void;onOpenSavingsPot:()=>void;onOpenPartnerOffer:(offer:any)=>void;authenticated:boolean}) {
  const [section,setSection]=useState<"events"|"codes">("events");
  const [promos,setPromos] = useState<any[]>([]);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [refreshKey,setRefreshKey]=useState(0);
  const [revealedCodes,setRevealedCodes]=useState<Record<string,boolean>>({});
  const [copiedCode,setCopiedCode]=useState<string>("");
  useEffect(()=>{
    if(section!=="codes")return;
    let active=true;
    async function load(){
      setLoading(true);setError("");
      try{
        if(!supabase)throw new Error("Нет подключения к базе данных.");
        const {data,error}=await supabase.rpc("list_public_promos");
        if(error)throw error;
        if(active)setPromos(data??[]);
      }catch(error){if(active)setError("Не удалось загрузить акции: "+("внутренняя ошибка"));}
      finally{if(active)setLoading(false);}
    }
    void load();return ()=>{active=false;};
  },[refreshKey,section]);
  const copy = async(code:string,id:string)=>{try{await navigator.clipboard.writeText(code);setCopiedCode(id);window.setTimeout(()=>setCopiedCode(current=>current===id?"":current),1800);}catch{setError("Не удалось скопировать код. Разрешите доступ к буферу обмена и повторите попытку.");}};
  return <><SectionTitle eyebrow="СПЕЦИАЛЬНЫЕ ПРЕДЛОЖЕНИЯ" title="Акции" description="Публичные предложения и промокоды."/>
    <div className="segmented-tabs"><button className={section==="events"?"active":""} onClick={()=>setSection("events")}>Мероприятия</button><button className={section==="codes"?"active":""} onClick={()=>setSection("codes")}>Промокоды</button></div>
    {section==="events" ? <>
      <button className="event-promo-card" onClick={onOpenEvent}>
        <span className="event-promo-art"><img src="/t2giga/events/new-year-card.webp" alt="Новогодняя акция — специальная цена 6,50 ₽ за ГБ"/></span>
        <span className="event-promo-copy"><span className="event-promo-status">НОВОГОДНЯЯ АКЦИЯ</span><strong>Новогодняя цена от Никиты!</strong><span>Гигабайты по специальной цене до конца года.</span><span className="event-promo-date">До 31 декабря 2026 года</span><span className="event-promo-more">Подробнее <ChevronRight size={15}/></span></span>
      </button>
      <button className="event-promo-card savings-event-card" onClick={onOpenSavingsPot}>
        <span className="savings-event-art"><img src="/t2giga/events/happy-pot-card.webp" alt="Счастливая копилка — розыгрыш призов"/></span>
        <span className="event-promo-copy"><span className="event-promo-status savings-event-status">РОЗЫГРЫШ ПРИЗОВ</span><strong>Счастливая копилка</strong><span>Копим монеты вместе: достигнем 500 ₽ — владелец проведёт розыгрыш подарка среди участников.</span><span className="event-promo-more">Заглянуть в копилку <ChevronRight size={15}/></span></span>
      </button>
    </> : <>
      <h2 className="section-heading">Промокоды от T2 Giga</h2>
      {error&&<div className="admin-message admin-error" role="alert">{error}<button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)}>Повторить загрузку</button></div>}
      {loading?<div className="empty-panel"><Percent/><b>Загружаем промокоды…</b></div>:!error&&promos.length===0?<div className="empty-panel"><Percent/><b>Пока нет опубликованных промокодов T2 Giga</b><span>Здесь собраны актуальные промокоды и специальные предложения от T2 Giga.</span></div>:!error&&
        <div className="action-promo-list">{promos.map(promo=><article className="action-promo-card" key={promo.id}>
          <div className="action-promo-brand"><img src={`${import.meta.env.BASE_URL}promo-logo.webp`} alt="T2 Giga"/></div>
          <div className="action-promo-content">
            <div className="action-promo-top"><b>−{Number(promo.discount_percent)}%</b><span>{promo.code==="WELCOME50"?"До использования":promo.ends_at?"До "+new Date(promo.ends_at).toLocaleDateString("ru-RU"):"Без срока окончания"}</span></div>
            <strong>{promo.code==="WELCOME50"?"Скидка на первый заказ":"Промокод T2 Giga"}</strong>
            <p>{promo.code==="WELCOME50"?"Скидка 50% на первый заказ гигабайтов.":"Специальное предложение от T2 Giga."}</p>
            <button className="action-promo-code" onClick={()=>{const id=String(promo.id);if(!revealedCodes[id])setRevealedCodes(current=>({...current,[id]:true}));else void copy(promo.code,id);}} aria-label={revealedCodes[String(promo.id)]?"Скопировать промокод":"Показать промокод"}><span>{!revealedCodes[String(promo.id)]?"Нажмите, чтобы открыть":copiedCode===String(promo.id)?"Скопировано":promo.code}</span><Copy size={17} aria-hidden="true"/></button>
          </div>
        </article>)}</div>}
      <PartnerOffersPanel onOpenOffer={onOpenPartnerOffer}/>
    </>}
  </>;
}
function PartnerOffersPanel({onOpenOffer}:{onOpenOffer:(offer:any)=>void}) {
  const [offers,setOffers]=useState<any[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [refreshKey,setRefreshKey]=useState(0);
  useEffect(()=>{
    let active=true;
    async function load(){
      if(!supabase){setError("Нет подключения к базе данных.");setLoading(false);return;}
      setLoading(true);setError("");
      const {data,error}=await supabase.from("partner_offers")
        .select("id,partner_name,title,description,price_kopecks,logo_path,cover_path,valid_until")
        .eq("is_active",true).order("sort_order").order("created_at",{ascending:false});
      if(!active)return;
      if(error){setError("Не удалось загрузить предложения партнёров. Проверьте применение миграции партнёрских заказов.");setOffers([]);}
      else setOffers(data??[]);
      setLoading(false);
    }
    void load();return ()=>{active=false;};
  },[refreshKey]);
  const imagePath=(path:string)=>`${import.meta.env.BASE_URL}${path.replace(/^\//,"")}`;
  return <>
    <h2 className="partner-offers-heading">От партнёров T2</h2>
    {error&&<div className="admin-message admin-error" role="alert">{error}<button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)}>Повторить загрузку</button></div>}
    {loading?<div className="empty-panel"><Ticket/><b>Загружаем предложения партнёров…</b></div>:
      !error&&offers.length===0?<div className="empty-panel"><Ticket/><b>Пока нет опубликованных предложений партнёров</b><span>Новые предложения появятся здесь после публикации.</span></div>:
      !error&&<div className="partner-offer-list">{offers.map(offer=><button type="button" className="partner-offer-compact" key={offer.id} onClick={()=>onOpenOffer(offer)}>
        <span className="partner-offer-compact-logo">{offer.logo_path?<img src={imagePath(offer.logo_path)} alt=""/>:<b>{String(offer.partner_name||"T").slice(0,1)}</b>}</span>
        <span className="partner-offer-compact-copy"><strong>{offer.title}</strong><small>{offer.partner_name}</small></span>
        <ChevronRight size={19} className="partner-offer-compact-arrow"/>
      </button>)}</div>}
  </>;
}

function PartnerOfferDetailPage({offer,authenticated,onBack}:{offer:any;authenticated:boolean;onBack:()=>void}) {
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [orderSubmitted,setOrderSubmitted]=useState(false);
  const idempotencyKeyRef=useRef<string|null>(null);
  const [showOfferConditions,setShowOfferConditions]=useState(false);
  const imagePath=(path:string)=>`${import.meta.env.BASE_URL}${path.replace(/^\//,"")}`;
  const buy=async()=>{
    if(!supabase||busy)return;
    if(!authenticated){setMessage("Откройте мини-приложение через Telegram и дождитесь входа.");setOrderSubmitted(false);return;}
    if(!window.confirm(`Оформить заказ «${offer.partner_name} — ${offer.title}» за ${money(Number(offer.price_kopecks)/100)}?`))return;
    setBusy(true);setMessage("");setOrderSubmitted(false);
    let orderCreated=false;
    try{
      const key=idempotencyKeyRef.current??crypto.randomUUID();
      idempotencyKeyRef.current=key;
      const {data:orderId,error:orderError}=await supabase.rpc("create_partner_order",{p_offer_id:offer.id,p_idempotency_key:key});
      if(orderError)throw orderError;
      orderCreated=true;
      idempotencyKeyRef.current=null;
      setOrderSubmitted(true);
      setMessage("Промокод заказан! Статус заказа — в профиле → «Заказы» или в Telegram-боте @T2Gigabot.");
      try{await supabase.functions.invoke("notify-owner-partner-order",{body:{orderId}});}catch{/* Заказ уже сохранён; уведомление можно повторить из панели владельца. */}
    }catch{
      setOrderSubmitted(orderCreated);
      setMessage(orderCreated
        ?"Промокод заказан! Статус заказа — в профиле → «Заказы» или в Telegram-боте @T2Gigabot."
        :"Не удалось оформить заказ. Обновите страницу и попробуйте ещё раз.");
    }finally{setBusy(false);}
  };
  return <section className="partner-offer-detail partner-offer-standalone">
    <button type="button" className="partner-offer-detail-back" onClick={onBack}><ArrowLeft size={18}/> Назад к предложениям</button>
    <div className="partner-offer-detail-hero">
      {offer.cover_path&&<img className="partner-offer-detail-cover" src={imagePath(offer.cover_path)} alt=""/>}
      <div className="partner-offer-detail-brand">
        {offer.logo_path?<img src={imagePath(offer.logo_path)} alt={offer.partner_name}/>:<span>{String(offer.partner_name||"T").slice(0,1)}</span>}
        <div><small>{offer.partner_name}</small><h1>{offer.title}</h1></div>
      </div>
    </div>
    <div className="partner-offer-detail-body">
      {message&&<div className={orderSubmitted?"partner-order-notice":"admin-message"} role="status">{orderSubmitted&&<span className="partner-order-notice-check">✓</span>}{message}</div>}
      <div className="partner-offer-detail-price"><span>Стоимость промокода</span><strong>{money(Number(offer.price_kopecks)/100)}</strong></div>
      <button type="button" className="partner-offer-conditions-link" onClick={()=>setShowOfferConditions(true)}><span>Подробные условия</span><ChevronRight size={19}/></button>
      {offer.valid_until&&<div className="partner-offer-detail-row"><Clock3 size={19}/><span>Акция действует до {String(offer.valid_until).split("-").reverse().join(".")}</span></div>}
      <div className="partner-offer-detail-row partner-offer-terms"><ShieldCheck size={19}/><span>После оформления заказа напишите владельцу в <a className="partner-offer-contact-link" href="http://t.me/T2_Giga?direct" target="_blank" rel="noopener noreferrer">личные сообщения Telegram-канала T2 Giga</a>, чтобы согласовать оплату и получить промокод.</span></div>
      <button className="button button-primary partner-offer-buy" disabled={busy} onClick={()=>void buy()}>{busy?"Оформляем…":"Оформить предложение"}</button>
    </div>
    {showOfferConditions&&<div className="partner-offer-modal-backdrop" role="presentation" onClick={()=>setShowOfferConditions(false)}><section className="partner-offer-conditions-modal" role="dialog" aria-modal="true" aria-labelledby="partner-offer-conditions-title" onClick={e=>e.stopPropagation()}><div className="partner-offer-conditions-modal-head"><h3 id="partner-offer-conditions-title">Подробные условия</h3><button type="button" aria-label="Закрыть" onClick={()=>setShowOfferConditions(false)}>×</button></div><p>{offer.description||"Специальное предложение от партнёра T2 Giga."}</p></section></div>}
  </section>;
}

function NewYearEventPage() {
  return <section className="new-year-event-page">
    <div className="new-year-event-hero"><img src="/t2giga/events/new-year-header.webp" alt="Новогоднее предложение T2 Giga — 6,50 ₽ за ГБ"/></div>
    <div className="new-year-event-content">
      <span className="event-promo-status">НОВОГОДНЯЯ АКЦИЯ</span>
      <h1>Новогодняя цена от Никиты!</h1>
      <p className="new-year-event-lead">Встречайте Новый год с выгодой: заказывайте гигабайты от поставщика Никиты по специальной цене.</p>
      <div className="new-year-event-price-compare">
        <div><span>До конца акции</span><strong>6,50 ₽ <small>/ ГБ</small></strong></div>
        <div><span>С 1 января 2027 года</span><strong>7,50 ₽ <small>/ ГБ</small></strong></div>
      </div>
      <div className="new-year-event-conditions">
        <h2>Условия акции</h2>
        <ul>
          <li>Специальная цена действует только на пакеты поставщика Никиты.</li>
          <li>Акция действует по 31 декабря 2026 года включительно.</li>
          <li>Цена 6,50 ₽ за 1 ГБ фиксируется для заказов, оформленных до окончания акции, даже если их обработка состоится в январе.</li>
          <li>С 1 января 2027 года цена составит 7,50 ₽ за 1 ГБ.</li>
        </ul>
      </div>
      <div className="new-year-event-note"><ShieldCheck size={18}/><span>При оформлении заказа проверяйте выбранного поставщика и итоговую стоимость перед подтверждением.</span></div>
    </div>
  </section>;
}
function PersonalPromosPage({authenticated}:{authenticated:boolean}) {
  const [promos,setPromos] = useState<any[]>([]);
  const [welcome50Eligible,setWelcome50Eligible]=useState(false);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [copied,setCopied] = useState<string>("");
  const [revealed,setRevealed] = useState<Record<string,boolean>>({});
  const [refreshKey,setRefreshKey]=useState(0);
  useEffect(()=>{
    let active=true;
    async function load(){
      setLoading(true);setError("");
      try{
        if(!supabase||!authenticated){setPromos([]);setWelcome50Eligible(false);return;}
        const [personalResult,welcomeResult]=await Promise.all([
          supabase.rpc("list_my_personal_promos"),
          supabase.rpc("can_use_welcome50")
        ]);
        if(personalResult.error)throw personalResult.error;
        if(welcomeResult.error)throw welcomeResult.error;
        if(active){setPromos(personalResult.data??[]);setWelcome50Eligible(welcomeResult.data===true);}
      }catch{if(active)setError("Не удалось загрузить промокоды. Попробуйте ещё раз.");}
      finally{if(active)setLoading(false);}
    }
    void load();return ()=>{active=false;};
  },[authenticated,refreshKey]);
  const copy=async(code:string,id:string)=>{
    try{await navigator.clipboard.writeText(code);setCopied(id);window.setTimeout(()=>setCopied(current=>current===id?"":current),1800);}
    catch{setError("Не удалось скопировать код. Разрешите доступ к буферу обмена и повторите попытку.");}
  };
  const allPromos=[...(welcome50Eligible?[{id:"welcome50",code:"WELCOME50",discount_percent:50,ends_at:null,description:"Скидка 50% на первый заказ гигабайтов. Введите промокод при оформлении заказа. Действует один раз на аккаунт.",kind:"welcome"}]:[]),...promos.map(p=>({...p,kind:"personal"}))];
  return <><SectionTitle eyebrow="ЛИЧНЫЙ РАЗДЕЛ" title="Мои промокоды" description="Ваши доступные персональные предложения и скидки."/>
    {!authenticated?<div className="empty-panel"><Ticket/><b>Требуется вход через Telegram</b><span>Откройте мини-приложение через Telegram, чтобы проверить доступные промокоды.</span></div>:
    error?<div className="admin-message admin-error" role="alert">{error}<button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)}>Повторить загрузку</button></div>:
    loading?<div className="empty-panel"><Ticket/><b>Загружаем промокоды…</b></div>:
    allPromos.length===0?<div className="empty-panel"><Ticket/><b>Доступных промокодов пока нет</b><span>Когда появятся персональные предложения, они будут собраны здесь.</span></div>:
    <div className="personal-promo-list">{allPromos.map(promo=><article className="personal-promo-card" key={promo.id}>
      <div className="personal-promo-top"><b>−{Number(promo.discount_percent)}%</b><span>{promo.kind==="welcome"?"До использования":promo.ends_at?"До "+new Date(promo.ends_at).toLocaleDateString("ru-RU"):"Без срока окончания"}</span></div>
      <p>{promo.description||(promo.kind==="welcome"?"Скидка 50% на первый заказ гигабайтов. Один раз на аккаунт.":"Персональный промокод для вашего аккаунта.")}</p>
      <button className="personal-promo-code" onClick={()=>{if(!revealed[promo.id])setRevealed(current=>({...current,[promo.id]:true}));else void copy(promo.code,promo.id);}} aria-label={revealed[promo.id]?"Скопировать промокод":"Показать промокод"}><span>{!revealed[promo.id]?"Нажмите, чтобы открыть":copied===promo.id?"Скопировано":promo.code}</span><Copy size={17} aria-hidden="true"/></button>
    </article>)}</div>}
  </>;
}
function MorePage({open,isOwner}:{open:(p:Page)=>void;isOwner:boolean}) {
  const items = [...(isOwner ? [{t:"Админ-панель",d:"Управление T2 Giga",i:<ShieldCheck/>,p:"admin" as Page}] : []),{t:"Отзывы",d:"Исторические отзывы и новые оценки",i:<MessageCircle/>,p:"reviews" as Page},{t:"Журнал продаж",d:"Публичные события передачи ГБ",i:<History/>,p:"log" as Page},{t:"Помощь",d:"Инструкция и ответы на вопросы",i:<CircleHelp/>,p:"help" as Page},{t:"Политика конфиденциальности",d:"Обработка персональных данных",i:<FileText/>,p:"privacy" as Page},{t:"Условия покупки",d:"Правила оформления и получения ГБ",i:<BookOpen/>,p:"terms" as Page}];
  return <><SectionTitle eyebrow="НАВИГАЦИЯ" title="Ещё" description="Дополнительные разделы T2 Giga."/><div className="menu-list">{items.map(x=><button key={x.t} className="menu-row" onClick={()=>open(x.p)}><span className="menu-icon">{x.i}</span><span><b>{x.t}</b><small>{x.d}</small></span><ChevronRight/></button>)}</div></>;
}
function ProfilePage({open,authenticated,authName}:{open:(p:Page)=>void;authenticated:boolean;authName:string}) {
  const [publicName,setPublicName]=useState("");
  const [approvedPublicName,setApprovedPublicName]=useState("");
  const [nameRequest,setNameRequest]=useState<any>(null);
  const [loadingName,setLoadingName]=useState(false);
  const [savingName,setSavingName]=useState(false);
  const [nameMessage,setNameMessage]=useState("");
  const items = [
    {t:"Мои заказы",d:"История покупок и статусы заказов",i:<ShoppingBag/>,p:"orders" as Page},
    {t:"Мои промокоды",d:"Персональные предложения для вашего аккаунта",i:<Ticket/>,p:"promos" as Page},
    {t:"Уведомления",d:"Важные сообщения и обновления",i:<Bell/>,p:"notifications" as Page},
  ];
  useEffect(()=>{
    let active=true;
    async function loadPublicName(){
      if(!supabase||!authenticated)return;
      setLoadingName(true);
      try{
        const {data:userData,error:userError}=await supabase.auth.getUser();
        if(userError||!userData.user)throw userError||new Error("Не удалось определить аккаунт.");
        const {data,error}=await supabase.rpc("customer_public_name_state");
        if(error)throw error;
        if(active){
          setApprovedPublicName(data?.approved_name??"");
          setPublicName(data?.requested_name??data?.approved_name??"");
          setNameRequest(data?.status?data:null);
        }
      }catch{
        if(active)setNameMessage("Не удалось загрузить публичное имя. Попробуйте обновить страницу.");
      }finally{if(active)setLoadingName(false);}
    }
    void loadPublicName();
    return ()=>{active=false;};
  },[authenticated]);
  const savePublicName=async()=>{
    if(!supabase||!authenticated||savingName)return;
    const value=publicName.trim();
    if(value.length<2||value.length>32){setNameMessage("Укажите имя длиной от 2 до 32 символов.");return;}
    setSavingName(true);setNameMessage("");
    try{
      const {data:userData,error:userError}=await supabase.auth.getUser();
      if(userError||!userData.user)throw userError||new Error("Не удалось определить аккаунт.");
      const {data,error}=await supabase.rpc("customer_submit_public_name",{p_requested_name:value});
      if(error)throw error;
      if(data?.status==="already_approved"){
        setApprovedPublicName(data.approved_name??value);
        setNameMessage("");
      }else{
        setNameRequest({status:"pending",requested_name:value});
        setNameMessage("");
        if(data?.request_id){
          let notice=await supabase.functions.invoke("notify-public-name",{body:{action:"request",requestId:data.request_id}});
          if(notice.error||notice.data?.delivery==="failed"){
            await new Promise(resolve=>setTimeout(resolve,1200));
            notice=await supabase.functions.invoke("notify-public-name",{body:{action:"request",requestId:data.request_id}});
          }
          if(notice.error||notice.data?.delivery==="failed")setNameMessage("Запрос сохранён, но уведомление владельцу не отправилось. Владелец увидит его в панели.");
        }
      }
    }catch{
      setNameMessage("Не удалось сохранить имя. Проверьте подключение и повторите попытку.");
    }finally{setSavingName(false);}
  };
  return <><SectionTitle eyebrow="ЛИЧНЫЙ КАБИНЕТ" title="Профиль" description={authenticated ? (authName || "Ваш аккаунт Telegram") : "Откройте мини-приложение через Telegram, чтобы войти в аккаунт."}/>
    <div className="profile-hero"><img loading="lazy" decoding="async" className="avatar big owner-profile-avatar" src={avatarUrl("owner")} alt="Аватар владельца"/><div><h2>{authenticated ? authName || "Пользователь Telegram" : "Гость"}</h2><p>{authenticated ? "Аккаунт Telegram подключён" : "Вход не выполнен"}</p><span className="muted">{authenticated ? "Ваши заказы и персональные предложения доступны ниже." : "После входа здесь появятся ваши личные данные."}</span></div></div>
    {authenticated&&<section className="profile-public-name"><h2>Имя для розыгрышей</h2><p>Публичное имя будет видно только в случае вашей победы. Перед использованием его проверяет владелец.</p>
      {approvedPublicName&&<p className="profile-approved-name">Действующее имя: <b>{approvedPublicName}</b></p>}
      <label htmlFor="public-display-name">{approvedPublicName?"Предложить новое имя":"Ваше публичное имя"}</label><input id="public-display-name" className="field" value={publicName} onChange={event=>setPublicName(event.target.value)} maxLength={32} placeholder="2–32 символа: буквы, цифры, пробел, - или _"/>
      <button className="button button-primary" onClick={()=>void savePublicName()} disabled={savingName||loadingName||nameRequest?.status==="pending"}>{savingName?"Отправляем…":nameRequest?.status==="pending"?"Запрос отправлен":"Отправить на проверку"}</button>{nameMessage&&<p className="hint" role="status">{nameMessage}</p>}</section>}
    <div className="menu-list profile-menu">{items.map(x=><button key={x.t} className="menu-row" onClick={()=>open(x.p)}><span className="menu-icon">{x.i}</span><span><b>{x.t}</b><small>{x.d}</small></span><ChevronRight/></button>)}</div><a className="button button-outline full ask-question" href="https://t.me/T2_Giga/?direct" target="_blank" rel="noreferrer"><MessageCircle size={17}/> Задать вопрос в Telegram</a>
  </>;
}
function NotificationsPage({authenticated}:{authenticated:boolean}) {
  const [items,setItems]=useState<any[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState("");
  const [refreshKey,setRefreshKey]=useState(0);
  useEffect(()=>{
    let active=true;
    async function load(){
      setLoading(true);setError("");
      try {
        if(!supabase)throw new Error("Нет подключения к базе данных.");
        if(!authenticated){if(active)setItems([]);return;}
        const {data:userData,error:userError}=await supabase.auth.getUser();
        if(userError||!userData.user)throw userError||new Error("Не удалось определить аккаунт. Повторите вход через Telegram.");
        const {data,error:queryError}=await supabase.from("notifications")
          .select("id,title,body,event_type,order_status,telegram_delivery_status,created_at,read_at")
          .eq("user_id",userData.user.id).order("created_at",{ascending:false}).limit(100);
        if(queryError)throw queryError;
        if(active)setItems(data??[]);
      } catch(error) {
        if(active){setError("Не удалось загрузить уведомления: "+("внутренняя ошибка"));setItems([]);}
      } finally {if(active)setLoading(false);}
    }
    void load();
    const refresh=window.setInterval(()=>{if(active&&!document.hidden)setRefreshKey(value=>value+1);},30000);
    return ()=>{active=false;window.clearInterval(refresh);};
  },[authenticated,refreshKey]);
  const markRead=async(id:string)=>{
    if(!supabase||busy)return;
    setBusy(id);setError("");
    try {
      const readAt=new Date().toISOString();
      const {error}=await supabase.from("notifications").update({read_at:readAt}).eq("id",id);
      if(error)throw error;
      setItems(old=>old.map(item=>item.id===id?{...item,read_at:readAt}:item));
    } catch(error) {
      setError("Не удалось отметить уведомление: "+("внутренняя ошибка"));
    } finally {setBusy("");}
  };
  const unread=items.filter(item=>!item.read_at).length;
  return <><SectionTitle eyebrow="ЛИЧНЫЙ КАБИНЕТ" title="Уведомления" description="Важные сообщения о заказах и работе аккаунта."/>
    {!authenticated ? <div className="empty-panel"><Bell/><b>Требуется вход через Telegram</b><span>Откройте мини-приложение через Telegram, чтобы увидеть уведомления.</span></div> :
      <div className="help-block">
        <div className="admin-orders-heading"><div><h2>История уведомлений</h2><p className="hint">{unread?unread+" непрочитанных":"Все сообщения просмотрены"}</p></div><button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)} disabled={loading}>Обновить</button></div>
        <div className="admin-message">Чтобы получать сообщения, откройте бота <a href="https://t.me/T2Gigabot" target="_blank" rel="noreferrer" className="telegram-link">@T2Gigabot</a> и нажмите «Запустить» или отправьте /start.</div>
        {error&&<div className="admin-message admin-error" role="alert">{error}<button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)} disabled={loading}>Повторить загрузку</button></div>}
        {loading?<p className="hint">Загружаем уведомления…</p>:error&&items.length===0?null:items.length===0?<div className="empty-panel"><Bell/><b>Пока нет уведомлений</b><span>Здесь появятся сообщения о заказах, публичном имени и других событиях аккаунта.</span></div>:
          <div className="notification-feed">{items.map(item=>{
            const isNameEvent=item.event_type==="public_name";
            const delivery=item.telegram_delivery_status;
            const deliveryLabel=delivery==="sent"?"Отправлено ботом":delivery==="not_linked"?"Бот не подключён":delivery==="failed"?"Не удалось отправить":delivery==="superseded"?"Заменено новым сообщением":delivery==="sending"?"Отправляется…":"Ожидает отправки";
            return <article className={`notification-card${item.read_at?" is-read":" is-unread"}`} key={item.id}>
              <div className="notification-card-heading">
                <span className="notification-card-icon">{isNameEvent?"✦":"●"}</span>
                <div className="notification-card-title"><small>{isNameEvent?"СЧАСТЛИВАЯ КОПИЛКА":"T2 GIGA"}</small><b>{item.title}</b></div>
                <span className={`notification-read-state${item.read_at?"":" new"}`}>{item.read_at?"Прочитано":"Новое"}</span>
              </div>
              <p className="notification-card-body">{item.body}</p>
              <div className="notification-card-footer"><time>{new Date(item.created_at).toLocaleString("ru-RU")}</time><span className={`notification-delivery ${delivery==="sent"?"success":delivery==="failed"||delivery==="not_linked"?"warning":""}`}>{deliveryLabel}</span></div>
              {delivery==="not_linked"&&<p className="notification-card-hint">Откройте @T2Gigabot и нажмите «Запустить» или отправьте /start, чтобы подключить сообщения.</p>}
              {!item.read_at&&<button className="button button-outline small notification-read-button" disabled={busy===item.id} onClick={()=>void markRead(item.id)}>{busy===item.id?"Сохраняем…":"Отметить прочитанным"}</button>}
            </article>;
          })}</div>}
      </div>}
  </>;
}
function LinkIconForBroadcast(){return <span aria-hidden="true">↗</span>;}

const partnerLogoFiles = [
  "dodo-pizza.webp","gorbilet.webp","kari-kids.webp","kari.webp","lenta.webp","litres.webp",
  "magnit-cosmetic.webp","magnit-delivery.webp","magnit-pharmacy.webp","magnit.webp","ozon-travel.webp",
  "rostics.webp","schastlivy-vzglyad.webp","sportmaster.webp","t2-mixx.webp","tvoe.webp","uchi-ru.webp",
  "vkusno.webp","yandex-360.webp","yandex-afisha.webp","yandex-go.webp","yandex-market.webp","yandex-travel.webp"
];
const partnerCoverFiles = [
  "dodo-pizza-cover.webp","gorbilet-cover.webp","kari-cover.webp","kari-kids-cover.webp","lenta-cover.webp",
  "litres-cover.webp","magnit-cosmetic-cover.webp","magnit-cover.webp","magnit-delivery-cover.webp",
  "magnit-pharmacy-cover.webp","ozon-travel-cover.webp","rostics-cover.webp","schastlivy-vzglyad-cover.webp",
  "sportmaster-cover.webp","t2-mixx-cover.webp","tvoe-cover.webp","uchi-ru-cover.webp","vkusno-cover.webp",
  "yandex-360-cover.webp","yandex-afisha-cover.webp","yandex-go-cover.webp","yandex-market-cover.webp","yandex-travel-cover.webp"
];
const partnerImageLabel=(file:string)=>file.replace(/-cover\\.webp$|\\.webp$/,"").replace(/-/g," ").replace(/\\b\\w/g,char=>char.toUpperCase());

function PartnerOffersAdmin({active}:{active:boolean}) {
  const [offers,setOffers]=useState<any[]>([]);
  const [loading,setLoading]=useState(false);
  const [saving,setSaving]=useState(false);
  const [editingId,setEditingId]=useState("");
  const [partnerName,setPartnerName]=useState("");
  const [title,setTitle]=useState("");
  const [description,setDescription]=useState("");
  const [price,setPrice]=useState("");
  const [validUntil,setValidUntil]=useState("");
  const [logoPath,setLogoPath]=useState("");
  const [coverPath,setCoverPath]=useState("");
  const [sortOrder,setSortOrder]=useState("10");
  const [isActive,setIsActive]=useState(true);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [refreshKey,setRefreshKey]=useState(0);
  const [search,setSearch]=useState("");
  const [visibility,setVisibility]=useState<"all"|"active"|"hidden">("all");
  const reset=()=>{
    setEditingId("");setPartnerName("");setTitle("");setDescription("");setPrice("");setValidUntil("");
    setLogoPath("");setCoverPath("");setSortOrder("10");setIsActive(true);
  };
  const load=async()=>{
    if(!supabase)return;
    setLoading(true);setError("");
    try{
      const {data,error}=await supabase.from("partner_offers")
        .select("id,partner_name,title,description,price_kopecks,logo_path,cover_path,valid_until,is_active,sort_order")
        .order("sort_order").order("created_at",{ascending:false});
      if(error)throw error;
      setOffers(data??[]);
    }catch{setError("Не удалось загрузить каталог партнёров. Проверьте применение миграции партнёрских заказов.");}
    finally{setLoading(false);}
  };
  useEffect(()=>{if(active)void load();},[active,refreshKey]);
  const edit=(offer:any)=>{
    setEditingId(offer.id);setPartnerName(offer.partner_name);setTitle(offer.title);
    setDescription(offer.description??"");setPrice((Number(offer.price_kopecks)/100).toFixed(2));
    setValidUntil(offer.valid_until?String(offer.valid_until).split("-").reverse().join("."):"");
    setLogoPath(offer.logo_path??"");setCoverPath(offer.cover_path??"");
    setSortOrder(String(offer.sort_order??10));setIsActive(Boolean(offer.is_active));
    setNotice("");setError("");
  };
  const save=async()=>{
    if(!supabase||saving)return;
    const parsed=Number(price.replace(",","."));
    if(!partnerName.trim()||!title.trim()){setError("Укажите партнёра и название предложения.");return;}
    if(!Number.isFinite(parsed)||parsed<0||parsed>10000000){setError("Укажите корректную цену в рублях.");return;}
    let validUntilIso:string|null=null;
    if(validUntil.trim()){
      const match=validUntil.trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
      if(!match){setError("Введите дату в формате ДД.ММ.ГГГГ.");return;}
      const day=Number(match[1]),month=Number(match[2]),year=Number(match[3]);
      const check=new Date(Date.UTC(year,month-1,day));
      if(check.getUTCFullYear()!==year||check.getUTCMonth()!==month-1||check.getUTCDate()!==day){
        setError("Укажите существующую дату.");return;
      }
      validUntilIso=`${match[3]}-${match[2]}-${match[1]}`;
    }
    const nextSortOrder=editingId?Number(sortOrder):Math.max(0,...offers.map(offer=>Number(offer.sort_order)||0))+10;
    const payload={partner_name:partnerName.trim(),title:title.trim(),description:description.trim(),
      price_kopecks:Math.round(parsed*100),valid_until:validUntilIso,logo_path:logoPath||null,cover_path:coverPath||null,
      sort_order:nextSortOrder,is_active:isActive,updated_at:new Date().toISOString()};
    setSaving(true);setError("");setNotice("");
    try{
      const result=editingId
        ?await supabase.from("partner_offers").update(payload).eq("id",editingId)
        :await supabase.from("partner_offers").insert(payload);
      if(result.error)throw result.error;
      setNotice(editingId?"Предложение обновлено.": "Предложение добавлено в каталог.");
      reset();await load();
    }catch{setError("Не удалось сохранить предложение. Проверьте поля и права владельца.");}
    finally{setSaving(false);}
  };
  const toggle=async(offer:any)=>{
    if(!supabase||saving)return;
    setSaving(true);setError("");setNotice("");
    try{
      const {error}=await supabase.from("partner_offers").update({is_active:!offer.is_active,updated_at:new Date().toISOString()}).eq("id",offer.id);
      if(error)throw error;
      setNotice(!offer.is_active?"Предложение опубликовано.":"Предложение снято с публикации.");
      await load();
    }catch{setError("Не удалось изменить публикацию предложения.");}
    finally{setSaving(false);}
  };
  const filteredOffers=offers.filter(offer=>{
    const q=search.trim().toLocaleLowerCase("ru");
    const matchesText=!q||String(offer.partner_name+" "+offer.title+" "+(offer.description??"")).toLocaleLowerCase("ru").includes(q);
    const matchesVisibility=visibility==="all"||(visibility==="active"?offer.is_active:!offer.is_active);
    return matchesText&&matchesVisibility;
  });
  const logoOptions=[{value:"",label:"Без логотипа"},...partnerLogoFiles.map(file=>({value:"partners/logo/"+file,label:partnerImageLabel(file)}))];
  const coverOptions=[{value:"",label:"Без обложки"},...partnerCoverFiles.map(file=>({value:"partners/cover/"+file,label:partnerImageLabel(file)}))];
  return <details open={active} style={{display:active?"":"none"}} className="admin-section">
    <summary><span><b>Управление акциями партнёров</b><small>Создание, редактирование, публикация и удаление предложений</small></span><span className="admin-section-count"><Ticket size={16}/></span></summary>
    <div className="help-block admin-editor partner-admin-editor">
      <div className="admin-orders-heading"><div><h2>{editingId?"Редактирование предложения":"Новое предложение"}</h2><p className="hint">Заполни карточку партнёра и выбери изображения из готовой библиотеки.</p></div><button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)} disabled={loading}>Обновить</button></div>
      {error&&<div className="admin-message admin-error" role="alert">{error}</div>}
      {notice&&<div className="admin-message" role="status">{notice}</div>}
      <label className="admin-field">Партнёр<input className="field admin-input" value={partnerName} onChange={e=>setPartnerName(e.target.value)} maxLength={120} placeholder="Например, Лента"/></label>
      <label className="admin-field">Название предложения<input className="field admin-input" value={title} onChange={e=>setTitle(e.target.value)} maxLength={160} placeholder="Например, Скидка 20% на покупку"/></label>
      <label className="admin-field">Описание<textarea className="field admin-input" rows={3} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Условия и подробности предложения"/></label>
      <label className="admin-field">Цена для покупателя, ₽<input className="field admin-input" inputMode="decimal" value={price} onChange={e=>setPrice(e.target.value)} placeholder="199"/></label>
      <label className="admin-field">Акция действует до<input className="field admin-input" type="text" inputMode="numeric" value={validUntil} onChange={e=>setValidUntil(e.target.value)} placeholder="ДД.ММ.ГГГГ"/></label>
      <div className="partner-image-picker">
        <div className="partner-image-picker-heading"><b>Логотип партнёра</b><span>Выбери готовое изображение</span></div>
        <div className="partner-image-picker-control">
          <AdminSelect value={logoPath} onChange={setLogoPath} options={logoOptions} placeholder="Выбрать логотип" searchable/>
          {logoPath&&<img className="partner-image-preview partner-logo-preview" src={import.meta.env.BASE_URL+logoPath} alt="Предпросмотр логотипа"/>}
        </div>
      </div>
      <div className="partner-image-picker">
        <div className="partner-image-picker-heading"><b>Обложка карточки</b><span>Широкое изображение для каталога</span></div>
        <div className="partner-image-picker-control">
          <AdminSelect value={coverPath} onChange={setCoverPath} options={coverOptions} placeholder="Выбрать обложку" searchable/>
          {coverPath&&<img className="partner-image-preview partner-cover-preview" src={import.meta.env.BASE_URL+coverPath} alt="Предпросмотр обложки"/>}
        </div>
      </div>
      
      <label className="admin-checkbox"><input type="checkbox" checked={isActive} onChange={e=>setIsActive(e.target.checked)}/> Опубликовать предложение</label>
      <div className="admin-actions-row"><button className="button button-primary small" disabled={saving} onClick={()=>void save()}>{saving?"Сохраняем…":editingId?"Сохранить изменения":"Добавить предложение"}</button>{editingId&&<button className="button button-outline small" disabled={saving} onClick={reset}>Отмена</button>}</div>
      <div className="partner-admin-list-heading"><div><h3 className="section-heading">Каталог акций</h3><span>{offers.length} предложений · {offers.filter(item=>item.is_active).length} опубликовано</span></div></div>
      <label className="admin-field partner-admin-search">Поиск по партнёру или названию<input className="field admin-input" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Например, Лента или скидка"/></label>
      <div className="partner-admin-filters">
        <button type="button" className={visibility==="all"?"is-selected":""} onClick={()=>setVisibility("all")}>Все ({offers.length})</button>
        <button type="button" className={visibility==="active"?"is-selected":""} onClick={()=>setVisibility("active")}>Опубликованы ({offers.filter(item=>item.is_active).length})</button>
        <button type="button" className={visibility==="hidden"?"is-selected":""} onClick={()=>setVisibility("hidden")}>Скрыты ({offers.filter(item=>!item.is_active).length})</button>
      </div>
      {loading?<p className="hint">Загружаем каталог…</p>:offers.length===0?<div className="empty-panel"><Ticket/><b>Предложений пока нет</b><span>Добавьте первое предложение выше.</span></div>:filteredOffers.length===0?<div className="empty-panel"><b>Ничего не найдено</b><span>Измените запрос или фильтр.</span></div>:
        <div className="admin-order-list">{filteredOffers.map(offer=><article className="admin-order partner-admin-offer" key={offer.id}>
          <div className="admin-order-top"><b>{offer.partner_name} · {offer.title}</b><span className={offer.is_active?"partner-admin-status-live":"partner-admin-status-hidden"}>{offer.is_active?"Опубликовано":"Скрыто"}</span></div>
          <div className="admin-order-meta"><span>{offer.valid_until?"До "+String(offer.valid_until).split("-").reverse().join("."):"Без срока"} · {offer.logo_path?"Логотип":"Без логотипа"}{offer.cover_path?" · Обложка":""}</span><b>{money(Number(offer.price_kopecks)/100)}</b></div>
          <div className="admin-actions-row"><button className="button button-outline small" disabled={saving} onClick={()=>edit(offer)}>Редактировать</button><button className="button button-outline small" disabled={saving} onClick={()=>void toggle(offer)}>{offer.is_active?"Снять с публикации":"Опубликовать"}</button></div>
        </article>)}</div>}
    </div>
  </details>;
}
function PartnerOrdersAdmin({active}:{active:boolean}) {
  const [orders,setOrders]=useState<any[]>([]);
  const [refunds,setRefunds]=useState<Record<string,any>>({});
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [refreshKey,setRefreshKey]=useState(0);
  const labels:Record<string,string>={reserved:"Создан",awaiting_payment:"Ожидает оплаты",paid:"Оплачен",transferring:"Готовится отправка",completed:"Завершён",cancelled:"Отменён",expired:"Закрыт владельцем",refunded:"Возвращён"};
  const next:Record<string,string[]>={reserved:["awaiting_payment","cancelled"],awaiting_payment:["paid","cancelled"],paid:["transferring","cancelled"],transferring:["completed","cancelled"]};
  const load=async()=>{
    if(!supabase)return;
    setLoading(true);setError("");
    try{
      const {data,error}=await supabase.from("partner_orders").select("id,public_number,customer_id,partner_name,offer_title,amount_kopecks,received_amount_kopecks,valid_until,status,created_at,owner_telegram_delivery_status,buyer_telegram_delivery_status").order("created_at",{ascending:false}).limit(300);
      if(error)throw error;
      const rows=data??[];
      const refundQuery=rows.length?await supabase.from("partner_order_refunds").select("id,order_id,amount_kopecks,overpayment_kopecks,status,refund_confirmation,created_at,completed_at").in("order_id",rows.map((item:any)=>item.id)):{data:[],error:null};
      if(refundQuery.error)throw refundQuery.error;
      setRefunds(Object.fromEntries((refundQuery.data??[]).map((item:any)=>[item.order_id,item])));
      const ids=[...new Set(rows.map((item:any)=>item.customer_id))];
      const profiles=ids.length?await supabase.from("profiles").select("id,display_name,telegram_username,public_number").in("id",ids):{data:[],error:null};
      if(profiles.error)throw profiles.error;
      const map=Object.fromEntries((profiles.data??[]).map((profile:any)=>[profile.id,profile]));
      setOrders(rows.map((item:any)=>({...item,customer:map[item.customer_id]})));
    }catch{setError("Не удалось загрузить партнёрские заказы. Проверьте применение миграций.");}
    finally{setLoading(false);}
  };
  useEffect(()=>{if(active)void load();},[active,refreshKey]);
  const changeStatus=async(order:any,target:string)=>{
    if(!supabase||busy)return;
    let reason="";
    let receivedAmount:number|null=null;
    if(target==="cancelled"){
      reason=(window.prompt("Укажите причину отмены — она будет показана покупателю:")??"").trim();
      if(!reason)return;
      if(reason.length>1000){setError("Причина отмены не должна превышать 1000 символов.");return;}
      if(order.status==="awaiting_payment"&&order.received_amount_kopecks==null&&window.confirm("Получали ли вы оплату по этому заказу?")){
        const raw=(window.prompt("Введите фактически полученную сумму в рублях (например, 500 или 500,50):")??"").trim().replace(",",".");
        const match=raw.match(/^(\d+)(?:\.(\d{1,2}))?$/);
        if(!match){setError("Укажите сумму в рублях с точностью до копеек.");return;}
        receivedAmount=Number(match[1])*100+Number((match[2]??"").padEnd(2,"0"));
        if(!Number.isSafeInteger(receivedAmount)||receivedAmount<=0||receivedAmount>2147483647){setError("Сумма оплаты должна быть положительной и не превышать допустимый предел.");return;}
      }
    }
    if(target==="paid"){
      const raw=(window.prompt("Введите фактически полученную сумму в рублях (например, 500 или 500,50):")??"").trim().replace(",",".");
      const match=raw.match(/^(\d+)(?:\.(\d{1,2}))?$/);
      if(!match){setError("Укажите фактически полученную сумму в рублях с точностью до копеек.");return;}
      receivedAmount=Number(match[1])*100+Number((match[2]??"").padEnd(2,"0"));
      if(!Number.isSafeInteger(receivedAmount)||receivedAmount<=0||receivedAmount>2147483647){setError("Сумма оплаты должна быть положительной и не превышать допустимый предел.");return;}
    }
    setBusy(order.id);setError("");setNotice("");
    try{
      const {error}=await supabase.rpc("owner_update_partner_order_status",{p_order_id:order.id,p_new_status:target,p_reason:reason||null,p_received_amount_kopecks:receivedAmount});
      if(error)throw error;
      let delivery=await supabase.functions.invoke("send-partner-order-notification",{body:{orderId:order.id,status:target}});
      if(delivery.error||delivery.data?.delivery==="failed"){await new Promise(resolve=>setTimeout(resolve,1000));delivery=await supabase.functions.invoke("send-partner-order-notification",{body:{orderId:order.id,status:target}});}
      const result=delivery.data?.delivery;
      setNotice(result==="not_linked"?"Статус сохранён. Покупатель не подключил бота; уведомление доступно в приложении.":delivery.error||result==="failed"?"Статус сохранён, но Telegram не доставил уведомление. Можно повторить позже.":"Статус заказа обновлён. Покупатель уведомлён.");
      await load();
    }catch{setError("Не удалось изменить статус заказа. Проверьте соединение и повторите.");}
    finally{setBusy("");}
  };
  const correctPartnerReceivedAmount=async(order:any)=>{
    if(!supabase||busy||!["awaiting_payment","paid","transferring"].includes(order.status))return;
    const current=order.received_amount_kopecks==null?"":(Number(order.received_amount_kopecks)/100).toFixed(2);
    const raw=(window.prompt("Укажите фактически полученную сумму в рублях (например, 500 или 500,50):",current)??"").trim().replace(",",".");
    if(!raw)return;
    const match=raw.match(/^(\d+)(?:\.(\d{1,2}))?$/);
    if(!match){setError("Укажите сумму в рублях с точностью до копеек.");return;}
    const amount=Number(match[1])*100+Number((match[2]??"").padEnd(2,"0"));
    if(!Number.isSafeInteger(amount)||amount<=0||amount>2147483647){setError("Сумма должна быть положительной и не превышать допустимый предел.");return;}
    setBusy(order.id);setError("");setNotice("");
    try{
      const {error}=await supabase.rpc("owner_set_partner_order_received_amount",{p_order_id:order.id,p_received_amount_kopecks:amount});
      if(error)throw error;
      setNotice("Фактически полученная сумма сохранена.");
      await load();
    }catch{setError("Не удалось сохранить сумму оплаты. Проверьте статус заказа и повторите.");}
    finally{setBusy("");}
  };
  const completePartnerRefund=async(order:any)=>{
    const refund=refunds[order.id];
    if(!supabase||busy||!refund||refund.status!=="pending")return;
    const confirmation=(window.prompt("Укажите подтверждение фактического возврата (например, ID банковской операции):")??"").trim();
    if(confirmation.length<3||confirmation.length>500){setError("Нужно указать подтверждение возврата длиной от 3 до 500 символов.");return;}
    setBusy(order.id);setError("");setNotice("");
    try{
      const {error}=await supabase.rpc("owner_mark_partner_order_refund_completed",{p_order_id:order.id,p_confirmation:confirmation});
      if(error)throw error;
      let delivery=await supabase.functions.invoke("send-partner-order-notification",{body:{orderId:order.id,status:"refunded"}});
      if(delivery.error||delivery.data?.delivery==="failed"){await new Promise(resolve=>setTimeout(resolve,1000));delivery=await supabase.functions.invoke("send-partner-order-notification",{body:{orderId:order.id,status:"refunded"}});}
      setNotice(delivery.error||delivery.data?.delivery==="failed"?"Возврат отмечен выполненным. Telegram-уведомление не доставлено; его можно повторить.":"Возврат подтверждён, покупатель уведомлён.");
      await load();
    }catch{setError("Не удалось подтвердить возврат. Проверьте подтверждение и повторите.");}
    finally{setBusy("");}
  };
  const retryOwnerAlert=async(order:any)=>{
    if(!supabase||busy)return;setBusy(order.id);setNotice("");setError("");
    try{const {data,error}=await supabase.functions.invoke("notify-owner-partner-order",{body:{orderId:order.id}});if(error)throw error;
      setNotice(data?.owner_delivery==="sent"||data?.owner_delivery==="already_sent"?"Уведомление владельцу отправлено.":data?.owner_delivery==="not_linked"?"Сначала подключите бота владельца командой /start.":"Не удалось отправить уведомление. Попробуйте ещё раз.");await load();
    }catch{setError("Не удалось повторить уведомление владельцу.");}finally{setBusy("");}
  };
  const retryStatusAlert=async(order:any)=>{
    if(!supabase||busy)return;setBusy(order.id);setNotice("");setError("");
    try{
      const {data,error}=await supabase.functions.invoke("send-partner-order-notification",{body:{orderId:order.id,status:order.status}});
      if(error)throw error;
      const result=data?.delivery;
      setNotice(result==="sent"||result==="already_sent"?"Уведомление о статусе доставлено.":result==="not_linked"?"Покупатель не подключил Telegram-бота. Уведомление сохранено в приложении.":result==="already_processing"?"Уведомление уже отправляется.":result==="superseded"?"Статус заказа уже изменился; обновите список.":"Не удалось отправить уведомление. Попробуйте ещё раз.");
      await load();
    }catch{setError("Не удалось повторить уведомление о статусе заказа.");}finally{setBusy("");}
  };
  return <details open={active} style={{display:active?"":"none"}} className="admin-section">
    <summary><span><b>Заказы партнёрских промокодов</b><small>Покупки, оплата и отправка кодов вручную</small></span><span className="admin-section-count"><Ticket size={16}/></span></summary>
    <div className="help-block admin-editor">
      <div className="admin-orders-heading"><div><h2>Партнёрские заказы</h2><p className="hint">После оплаты отправьте промокод покупателю в личные сообщения и отметьте заказ завершённым.</p></div><button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)} disabled={loading}>Обновить</button></div>
      {error&&<div className="admin-message admin-error" role="alert">{error}</div>}{notice&&<div className="admin-message" role="status">{notice}</div>}
      {loading?<p className="hint">Загружаем партнёрские заказы…</p>:orders.length===0?<div className="empty-panel"><Ticket/><b>Партнёрских заказов пока нет</b><span>Новые покупки появятся здесь.</span></div>:
        <div className="admin-order-list">{orders.map(order=><article className="admin-order" key={order.id}>
          <div className="admin-order-top"><b>{publicId("PRM",order.public_number)} · {order.partner_name}</b><span>{labels[order.status]??order.status}</span></div>
          <div className="admin-order-meta"><span>{order.offer_title}</span><span>{money(Number(order.amount_kopecks)/100)}</span></div>
          {order.valid_until&&<p className="hint">Акция действует до {String(order.valid_until).split("-").reverse().join(".")}</p>}
          <p className="hint">Покупатель: {order.customer?.display_name||"Без имени"} · {order.customer?.telegram_username?"@"+order.customer.telegram_username:"Telegram не указан"} · {publicId("USR",order.customer?.public_number??0)}</p>
          <p className="hint">Создан: {new Date(order.created_at).toLocaleString("ru-RU")}</p>
          {order.received_amount_kopecks!=null&&<p className="hint">Фактически получено: {money(Number(order.received_amount_kopecks)/100)}</p>}
          {["awaiting_payment","paid","transferring"].includes(order.status)&&<button className="button button-outline small" disabled={!!busy} onClick={()=>void correctPartnerReceivedAmount(order)}>{order.received_amount_kopecks==null?"Записать полученную сумму":"Исправить сумму оплаты"}</button>}
          {order.status==="paid"&&<div className="admin-message">Оплата подтверждена. Отправьте покупателю промокод в личные сообщения Telegram, затем отметьте отправку.</div>}
          {refunds[order.id]?.status==="pending"&&<div className="admin-message admin-error"><b>Ожидает ручного возврата: {money(Number(refunds[order.id].amount_kopecks)/100)}</b><p className="hint">Укажите подтверждение банковской операции после фактического возврата покупателю.</p><button className="button button-primary small" disabled={!!busy} onClick={()=>void completePartnerRefund(order)}>{busy===order.id?"Сохраняем…":"Подтвердить выполненный возврат"}</button></div>}
          {refunds[order.id]?.status==="completed"&&<p className="hint">Возврат подтверждён: {money(Number(refunds[order.id].amount_kopecks)/100)} · {refunds[order.id].refund_confirmation}</p>}
          {order.status==="transferring"&&<div className="admin-message">Отправьте код покупателю в Telegram. После отправки отметьте заказ завершённым.</div>}
          {order.status==="reserved"&&<button className="button button-outline small" disabled={busy===order.id||(order.owner_telegram_delivery_status==="sent"&&order.buyer_telegram_delivery_status==="sent")} onClick={()=>void retryOwnerAlert(order)}>{busy===order.id?"Отправляем…":order.owner_telegram_delivery_status==="sent"&&order.buyer_telegram_delivery_status==="sent"?"Уведомления отправлены":order.owner_telegram_delivery_status==="sent"?"Повторить уведомление покупателю":"Повторить уведомления"}</button>}
          {order.status!=="reserved"&&<button className="button button-outline small" disabled={!!busy} onClick={()=>void retryStatusAlert(order)}>{busy===order.id?"Отправляем…":"Повторить уведомление о статусе"}</button>}
          {next[order.status]?.length>0&&<div className="admin-actions-row">{next[order.status].map(target=><button key={target} className={target==="cancelled"?"button button-outline small":"button button-primary small"} disabled={!!busy} onClick={()=>void changeStatus(order,target)}>{busy===order.id?"Сохраняем…":({awaiting_payment:"Подтвердить заказ",paid:"Подтвердить оплату",transferring:"Начать отправку",completed:"Код отправлен",cancelled:"Отменить",expired:"Закрыть"} as Record<string,string>)[target]}</button>)}</div>}
        </article>)}</div>}
    </div>
  </details>;
}

function AdminPage({suppliers,packages}:{suppliers:Supplier[];packages:PackageItem[]}) {
  const [activeAdminSection,setActiveAdminSection] = useState("overview");
  const [paymentPhone,setPaymentPhone] = useState("");
  const [paymentMethods,setPaymentMethods] = useState("Т-Банк\nСберБанк\nOzon Банк\nWB Банк\nПополнение баланса мобильного телефона");
  const [paymentInstructions,setPaymentInstructions] = useState("❕ После оплаты напишите в личные сообщения канала:\n✓ Скриншот оплаты и название банка, куда вы перевели деньги.\n✓ Номер телефона, на который нужно передать ГБ.\n\nЕсли гигабайты не поступили, сообщите нам в поддержку.");
  const [paymentSettingsLoading,setPaymentSettingsLoading] = useState(false);
  const [paymentSettingsSaving,setPaymentSettingsSaving] = useState(false);
  const [paymentSettingsMessage,setPaymentSettingsMessage] = useState("");
  const [paymentSettingsError,setPaymentSettingsError] = useState("");
  const [broadcastView,setBroadcastView] = useState<"mass"|"direct"|"archive">("mass");
  const [orderView,setOrderView] = useState<"active"|"archive">("active");
  const [supplierId,setSupplierId] = useState(suppliers[0]?.id ?? "");
  const selected = suppliers.find(s=>s.id===supplierId) ?? suppliers[0];
  const [name,setName] = useState(selected?.name ?? "");
  const [description,setDescription] = useState(selected?.role ?? "");
  const [restockDay,setRestockDay] = useState(String(selected?.restockDay ?? ""));
  const [totalGb,setTotalGb] = useState(0);
  const [reservedGb,setReservedGb] = useState(0);
  const [prices,setPrices] = useState<Record<number,string>>({});
  const [loading,setLoading] = useState(false);
  const [saving,setSaving] = useState(false);
  const [message,setMessage] = useState("");
  const [orders,setOrders] = useState<any[]>([]);
  const [refunds,setRefunds] = useState<any[]>([]);
  const [refundsLoading,setRefundsLoading] = useState(false);
  const [refundsError,setRefundsError] = useState("");
  const [refundConfirmationInputs,setRefundConfirmationInputs] = useState<Record<string,string>>({});
  const [refundCompletingId,setRefundCompletingId] = useState("");
  const [refundMessages,setRefundMessages] = useState<Record<string,string>>({});
  const [customerNumbers,setCustomerNumbers] = useState<Record<string,number>>({});
  const [ordersLoading,setOrdersLoading] = useState(false);
  const [ordersLoadingMore,setOrdersLoadingMore] = useState(false);
  const [ordersHasMore,setOrdersHasMore] = useState(true);
  const [ordersError,setOrdersError] = useState("");
  const [ordersExportBusy,setOrdersExportBusy] = useState(false);
  const [ordersExportMessage,setOrdersExportMessage] = useState("");
  const [orderTargets,setOrderTargets] = useState<Record<string,string>>({});
  const [receivedAmountInputs,setReceivedAmountInputs] = useState<Record<string,string>>({});
  const [savingReceivedAmount,setSavingReceivedAmount] = useState("");
  const [receivedAmountMessages,setReceivedAmountMessages] = useState<Record<string,string>>({});
  const [updatingOrder,setUpdatingOrder] = useState("");
  const [retryingOrderNotification,setRetryingOrderNotification] = useState("");
  const [orderNotificationMessages,setOrderNotificationMessages] = useState<Record<string,string>>({});
  const [retryingInitialOrderAlert,setRetryingInitialOrderAlert] = useState("");
  const [initialOrderAlertMessages,setInitialOrderAlertMessages] = useState<Record<string,string>>({});
  const [orderSearch,setOrderSearch] = useState("");
  const [orderStatusFilter,setOrderStatusFilter] = useState("all");
  const [expandedOrder,setExpandedOrder] = useState("");
  const [adminReviews,setAdminReviews] = useState<any[]>([]);
  const [historicalAdminReviews,setHistoricalAdminReviews] = useState<any[]>([]);
  const [customers,setCustomers] = useState<any[]>([]);
  const [customersLoading,setCustomersLoading] = useState(false);
  const [customersError,setCustomersError] = useState("");
  const [customerSearch,setCustomerSearch] = useState("");
  const [promos,setPromos] = useState<any[]>([]);
  const [promoLoading,setPromoLoading] = useState(false);
  const [promoSaving,setPromoSaving] = useState(false);
  const [promoTogglingId,setPromoTogglingId] = useState("");
  const [reviewActionId,setReviewActionId] = useState("");
  const [retryingReviewAlertId,setRetryingReviewAlertId] = useState("");
  const [reviewAlertMessages,setReviewAlertMessages] = useState<Record<string,string>>({});
  const [rejectionRetryEvents,setRejectionRetryEvents] = useState<Record<string,string>>(()=>{
    try {
      const saved=localStorage.getItem("t2giga-review-rejection-retries");
      const parsed=saved?JSON.parse(saved):{};
      return parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed:{};
    } catch {return {};}
  });
  const [retryingRejectionEventId,setRetryingRejectionEventId] = useState("");
  const [rejectionRetryMessages,setRejectionRetryMessages] = useState<Record<string,string>>({});
  const [publicNameRequests,setPublicNameRequests] = useState<any[]>([]);
  const [publicNameRequestsLoading,setPublicNameRequestsLoading] = useState(false);
  const [publicNameReviewBusy,setPublicNameReviewBusy] = useState("");
  const [publicNameReviewMessage,setPublicNameReviewMessage] = useState("");
  const [reasonDialog,setReasonDialog] = useState<{title:string;description:string;placeholder:string;min:number;max:number;confirmLabel:string;onSubmit:(value:string)=>void}|null>(null);
  const [reasonDialogValue,setReasonDialogValue] = useState("");
  useEffect(()=>{
    try {localStorage.setItem("t2giga-review-rejection-retries",JSON.stringify(rejectionRetryEvents));}
    catch {}
  },[rejectionRetryEvents]);
  const [historicalReviewsLoading,setHistoricalReviewsLoading] = useState(false);
  const [historicalReviewsError,setHistoricalReviewsError] = useState("");
  const [promoError,setPromoError] = useState("");
  const [promoCodeInput,setPromoCodeInput] = useState("");
  const [promoDiscount,setPromoDiscount] = useState("5");
  const [promoMaxUses,setPromoMaxUses] = useState("");
  const [promoStarts,setPromoStarts] = useState("");
  const [promoEnds,setPromoEnds] = useState("");
  const [promoType,setPromoType] = useState<"public"|"private"|"personal">("public");
  const [promoTelegramId,setPromoTelegramId] = useState("");
  const [reviewsLoading,setReviewsLoading] = useState(false);
  const [reviewsError,setReviewsError] = useState("");
  const [botSetupBusy,setBotSetupBusy] = useState(false);
  const [botSetupMessage,setBotSetupMessage] = useState("");
  const [botWebhookStatus,setBotWebhookStatus] = useState<"checking"|"connected"|"disconnected"|"error">("checking");
  const [broadcastMessage,setBroadcastMessage] = useState("");
  const broadcastEditorRef = useRef<HTMLTextAreaElement>(null);
  const [broadcastImage,setBroadcastImage] = useState<File|null>(null);
  const [broadcastImagePreview,setBroadcastImagePreview] = useState("");
  const broadcastImageInputRef = useRef<HTMLInputElement>(null);
  const [broadcastRecipients,setBroadcastRecipients] = useState<number|null>(null);
  const [broadcastBusy,setBroadcastBusy] = useState<"preview"|"test"|"send"| "">("");
  const [broadcastResult,setBroadcastResult] = useState("");
  const [broadcastError,setBroadcastError] = useState("");
  const [broadcastHistory,setBroadcastHistory] = useState<any[]>([]);
  const [broadcastDirectHistory,setBroadcastDirectHistory] = useState<any[]>([]);
  const [broadcastHistoryLoading,setBroadcastHistoryLoading] = useState(false);
  const [broadcastCustomerSearch,setBroadcastCustomerSearch] = useState("");
  const [broadcastCustomerId,setBroadcastCustomerId] = useState("");
  const [broadcastDirectBusy,setBroadcastDirectBusy] = useState(false);
  const [stats,setStats] = useState({totalOrders:0,todayOrders:0,completedOrders:0,cancelledOrders:0,customers:0,suppliers:0,pendingReviews:0,averageRating:0});
  const [statsLoading,setStatsLoading] = useState(true);
  const loadedAdminSections = useRef(new Set<string>());
  const [supplierSectionOpen,setSupplierSectionOpen] = useState(false);
  const [reviewsSectionOpen,setReviewsSectionOpen] = useState(false);
  const [statsError,setStatsError] = useState("");
  const loadPaymentSettings = async()=>{
    if(!supabase)return;
    setPaymentSettingsLoading(true);setPaymentSettingsError("");setPaymentSettingsMessage("");
    try{
      const {data,error}=await supabase.from("payment_settings").select("payment_phone,payment_methods,buyer_instructions,updated_at").eq("id",1).single();
      if(error)throw error;
      setPaymentPhone(data.payment_phone??"");
      setPaymentMethods((data.payment_methods??[]).join("\n"));
      setPaymentInstructions(data.buyer_instructions??"");
      setPaymentSettingsMessage(data.updated_at?"Загружены действующие реквизиты.":"");
    }catch{setPaymentSettingsError("Не удалось загрузить настройки оплаты. Проверьте применение миграции 008.");}
    finally{setPaymentSettingsLoading(false);}
  };
  const savePaymentSettings = async()=>{
    if(!supabase||paymentSettingsSaving)return;
    const methods=paymentMethods.split(/\r?\n/).map(value=>value.trim()).filter(Boolean);
    if(!paymentPhone.trim()||methods.length===0||!paymentInstructions.trim()){
      setPaymentSettingsError("Заполните номер, хотя бы один способ оплаты и инструкцию покупателю.");return;
    }
    setPaymentSettingsSaving(true);setPaymentSettingsError("");setPaymentSettingsMessage("");
    try{
      const {error}=await supabase.rpc("owner_save_payment_settings",{
        p_payment_phone:paymentPhone.trim(),p_payment_methods:methods,p_buyer_instructions:paymentInstructions.trim()
      });
      if(error)throw error;
      setPaymentSettingsMessage("Настройки сохранены. Новые инструкции будут использоваться при подтверждении следующих заказов.");
    }catch{setPaymentSettingsError("Не удалось сохранить настройки. Проверьте права владельца и миграцию 008.");}
    finally{setPaymentSettingsSaving(false);}
  };
  useEffect(()=>{if(activeAdminSection==="payments"&&!paymentSettingsLoading&&!paymentPhone)void loadPaymentSettings();},[activeAdminSection]);
  const loadStats = async()=>{
    if(!supabase){setStatsError("Нет подключения к Supabase.");setStatsLoading(false);return;}
    setStatsLoading(true);setStatsError("");
    try {
      const now=new Date();
      const dayStart=new Date(now.getFullYear(),now.getMonth(),now.getDate()).toISOString();
      const dayEnd=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1).toISOString();
      const {data,error}=await supabase.rpc("owner_dashboard_stats",{p_day_start:dayStart,p_day_end:dayEnd});
      if(error)throw error;
      if(!data||typeof data!=="object")throw new Error("Сервер не вернул статистику.");
      setStats({
        totalOrders:Number(data.totalOrders??0),todayOrders:Number(data.todayOrders??0),
        completedOrders:Number(data.completedOrders??0),cancelledOrders:Number(data.cancelledOrders??0),
        customers:Number(data.customers??0),suppliers:Number(data.suppliers??0),
        pendingReviews:Number(data.pendingReviews??0),averageRating:Number(data.averageRating??0)
      });
    } catch(error) {
      setStatsError("Не удалось загрузить статистику: "+("внутренняя ошибка"));
    } finally {setStatsLoading(false);}
  };
  const loadPromos = async()=>{
    if(!supabase){setPromoError("Нет подключения к Supabase.");setPromoLoading(false);return;}
    setPromoLoading(true);setPromoError("");
    try {
      const {data,error}=await supabase.from("promo_codes").select("id,code,discount_percent,max_uses,uses_count,starts_at,ends_at,is_active,created_at,promo_type,assigned_telegram_id").order("created_at",{ascending:false}).limit(100);
      if(error)throw error;
      setPromos(data??[]);
    } catch(error) {
      setPromoError("Не удалось загрузить промокоды: "+("внутренняя ошибка"));
      setPromos([]);
    } finally {setPromoLoading(false);}
  };
  const savePromo = async()=>{
    if(!supabase||promoSaving)return;
    const code=promoCodeInput.trim().toUpperCase();
    const discount=Number(promoDiscount);
    const maxUses=promoMaxUses.trim()===""?null:Number(promoMaxUses);
    if(!/^[A-ZА-Я0-9_-]{3,40}$/.test(code)){setPromoError("Код: 3–40 символов, только буквы, цифры, дефис или подчёркивание.");return;}
    if(!Number.isFinite(discount)||discount<=0||discount>100){setPromoError("Скидка должна быть от 0,01 до 100%.");return;}
    if(maxUses!==null&&(!Number.isInteger(maxUses)||maxUses<1)){setPromoError("Лимит использований должен быть положительным целым числом.");return;}
    const starts=promoStarts?new Date(promoStarts).toISOString():null;
    const ends=promoEnds?new Date(promoEnds).toISOString():null;
    if(starts&&ends&&new Date(ends)<=new Date(starts)){setPromoError("Дата окончания должна быть позже даты начала.");return;}
    const telegramId=promoTelegramId.trim();
    if(promoType==="personal"&&!/^\d{5,20}$/.test(telegramId)){setPromoError("Для персонального промокода выберите покупателя из списка.");return;}
    setPromoSaving(true);setPromoError("");
    try {
      const {error}=await supabase.from("promo_codes").insert({code,discount_percent:discount,max_uses:maxUses,starts_at:starts,ends_at:ends,is_active:true,promo_type:promoType,assigned_telegram_id:promoType==="personal"?telegramId:null});
      if(error)throw error;
      setPromoCodeInput("");setPromoDiscount("5");setPromoMaxUses("");setPromoStarts("");setPromoEnds("");setPromoType("public");setPromoTelegramId("");
      await loadPromos();
    } catch(error) {
      setPromoError("Не удалось создать промокод: "+("внутренняя ошибка"));
    } finally {setPromoSaving(false);}
  };
  const togglePromo = async(promo:any)=>{
    if(!supabase||promoTogglingId)return;
    setPromoTogglingId(promo.id);setPromoError("");
    try {
      const {error}=await supabase.from("promo_codes").update({is_active:!promo.is_active}).eq("id",promo.id);
      if(error)throw error;
      setPromos(old=>old.map(item=>item.id===promo.id?{...item,is_active:!promo.is_active}:item));
    } catch(error) {
      setPromoError("Не удалось изменить промокод: "+("внутренняя ошибка"));
    } finally {setPromoTogglingId("");}
  };
  const loadReviews = async()=>{
    if(!supabase){setReviewsError("Нет подключения к Supabase.");setReviewsLoading(false);return;}
    setReviewsLoading(true);setReviewsError("");
    const {data,error}=await supabase.from("reviews").select("id,supplier_id,order_id,customer_id,rating,body,author_name,is_anonymous,deal_outcome,is_published,created_at,order:orders!reviews_order_customer_supplier_fkey(gigabytes)").order("created_at",{ascending:false}).limit(100);
    if(error){setReviewsError("Не удалось загрузить отзывы: "+"внутренняя ошибка");setAdminReviews([]);}
    else {
      setAdminReviews((data??[]).map((review:any)=>({...review,gigabytes:review.order?.gigabytes??null})));
    }
    setReviewsLoading(false);
  };
  const retryOwnerReviewAlert = async(reviewId:string)=>{
    if(!supabase||retryingReviewAlertId)return;
    setRetryingReviewAlertId(reviewId);
    setReviewAlertMessages(old=>({...old,[reviewId]:""}));
    try {
      let result=await supabase.functions.invoke("notify-owner-new-review",{body:{reviewId}});
      if(result.error||result.data?.delivery==="failed"){
        await new Promise(resolve=>setTimeout(resolve,1200));
        result=await supabase.functions.invoke("notify-owner-new-review",{body:{reviewId}});
      }
      if(result.error)throw result.error;
      const delivery=result.data?.delivery;
      const message=delivery==="sent"?"Уведомление владельцу отправлено.":delivery==="not_linked"?"Telegram владельца не подключён.":delivery==="already_processed"?"Уведомление уже обработано. Повторная отправка не требуется.":delivery==="already_processing"?"Уведомление уже отправляется. Повторите позже.":"Не удалось подтвердить отправку уведомления.";
      setReviewAlertMessages(old=>({...old,[reviewId]:message}));
    } catch(error) {
      setReviewAlertMessages(old=>({...old,[reviewId]:"Не удалось отправить уведомление. Можно повторить попытку позже."}));
    } finally {setRetryingReviewAlertId("");}
  };
  const retryReviewRejectionAlert = async(eventId:string)=>{
    if(!supabase||retryingRejectionEventId)return;
    setRetryingRejectionEventId(eventId);
    setRejectionRetryMessages(old=>({...old,[eventId]:""}));
    try {
      let result=await supabase.functions.invoke("notify-review-rejection",{body:{eventId}});
      if(result.error||result.data?.delivery==="failed"){
        await new Promise(resolve=>setTimeout(resolve,1200));
        result=await supabase.functions.invoke("notify-review-rejection",{body:{eventId}});
      }
      if(result.error)throw result.error;
      const delivery=result.data?.delivery;
      const message=delivery==="sent"?"Уведомление покупателю отправлено.":delivery==="already_sent"?"Уведомление уже было отправлено.":delivery==="already_processing"?"Отправка уже выполняется. Повторите позже.":delivery==="not_linked"?"Покупатель ещё не подключил Telegram.":delivery==="failed"?"Telegram не доставил уведомление. Повторите позже.":"Не удалось подтвердить отправку.";
      setRejectionRetryMessages(old=>({...old,[eventId]:message}));
      if(delivery==="sent"||delivery==="already_sent")setRejectionRetryEvents(old=>{const next={...old};delete next[eventId];return next;});
    } catch(error) {
      setRejectionRetryMessages(old=>({...old,[eventId]:"Не удалось отправить уведомление. Можно повторить попытку позже."}));
    } finally {setRetryingRejectionEventId("");}
  };
  const setReviewPublished = async(reviewId:string,published:boolean)=>{
    if(!supabase||reviewActionId)return;
    setReviewActionId(reviewId);setReviewsError("");
    try {
      const {error}=await supabase.from("reviews").update({is_published:published}).eq("id",reviewId);
      if(error)throw error;
      setAdminReviews(old=>old.map(review=>review.id===reviewId?{...review,is_published:published}:review));
    } catch(error) {
      setReviewsError("Не удалось изменить публикацию: "+("внутренняя ошибка"));
    } finally {setReviewActionId("");}
  };
  const rejectReview = (reviewId:string)=>{
    if(!supabase||reviewActionId||!adminReviews.some(item=>item.id===reviewId))return;
    setReasonDialogValue("");
    setReasonDialog({title:"Отклонить отзыв",description:"Причина будет отправлена покупателю в Telegram. Не указывайте телефоны, адреса и другие личные данные.",placeholder:"Опишите причину отклонения…",min:1,max:1000,confirmLabel:"Отклонить отзыв",onSubmit:(value)=>void submitReviewRejection(reviewId,value)});
  };
  const submitReviewRejection = async(reviewId:string,entered:string)=>{
    if(!supabase||reviewActionId)return;
    const reason=entered.trim();
    if(!reason){setReviewsError("Для отклонения отзыва необходимо указать причину.");return;}
    if(reason.length>1000){setReviewsError("Причина не должна превышать 1000 символов.");return;}
    setReviewActionId(reviewId);setReviewsError("");
    try {
      const {data:eventId,error}=await supabase.rpc("owner_reject_review_with_reason",{p_review_id:reviewId,p_reason:reason});
      if(error)throw error;
      setAdminReviews(old=>old.filter(item=>item.id!==reviewId));
      try {
        let deliveryResult=await supabase.functions.invoke("notify-review-rejection",{body:{eventId}});
        if(deliveryResult.error||deliveryResult.data?.delivery==="failed"){
          await new Promise(resolve=>setTimeout(resolve,1200));
          deliveryResult=await supabase.functions.invoke("notify-review-rejection",{body:{eventId}});
        }
        const {data:delivery,error:deliveryError}=deliveryResult;
        if(deliveryError||delivery?.delivery==="failed"||delivery?.delivery==="not_linked"||delivery?.delivery==="already_processing"){
          const retryMessage=delivery?.delivery==="already_processing"
            ?"Отправка ещё выполняется. Если уведомление не придёт, повторите попытку позже."
            :delivery?.message||"Уведомление не доставлено. Доступен повтор.";
          setRejectionRetryEvents(old=>({...old,[eventId]:eventId}));
          setRejectionRetryMessages(old=>({...old,[eventId]:retryMessage}));
          setReviewsError("Отзыв отклонён, причина сохранена. Статус уведомления требует проверки.");
        }
      } catch(error) {
        setRejectionRetryEvents(old=>({...old,[eventId]:eventId}));
        setRejectionRetryMessages(old=>({...old,[eventId]:"Не удалось проверить доставку. Повторите отправку."}));
        setReviewsError("Отзыв отклонён, причина сохранена, но статус уведомления не подтверждён.");
      }
    } catch(error) {
      setReviewsError("Не удалось отклонить отзыв: "+("внутренняя ошибка"));
    } finally {setReviewActionId("");}
  };
  const loadHistoricalReviews = async()=>{
    if(!supabase){setHistoricalReviewsError("Нет подключения к Supabase.");setHistoricalReviewsLoading(false);return;}
    setHistoricalReviewsLoading(true);setHistoricalReviewsError("");
    try {
      const {data,error}=await supabase.from("historical_reviews").select("id,author,review_date,package_label,body,source_order,is_published,supplier_id").order("source_order");
      if(error)throw error;
      setHistoricalAdminReviews(data??[]);
    } catch(error) {
      setHistoricalReviewsError("Не удалось загрузить исторические отзывы: "+("внутренняя ошибка"));
      setHistoricalAdminReviews([]);
    } finally {setHistoricalReviewsLoading(false);}
  };
  const setHistoricalReviewSupplier = async(reviewId:number,supplierId:string)=>{
    if(!supabase)return;
    setReviewsError("");
    const {error}=await supabase.from("historical_reviews").update({supplier_id:supplierId||null}).eq("id",reviewId);
    if(error)setReviewsError("Не удалось привязать продавца к отзыву: "+"внутренняя ошибка");
    else setHistoricalAdminReviews(old=>old.map(review=>review.id===reviewId?{...review,supplier_id:supplierId||null}:review));
  };
  const loadOrders = async()=>{
    if(!supabase){setOrdersError("Нет подключения к Supabase.");setOrdersLoading(false);return;}
    setOrdersLoading(true);setOrdersError("");
    try {
      const {data,error}=await supabase.from("orders")
        .select("id,public_number,customer_id,supplier_id,package_id,gigabytes,amount_kopecks,received_amount_kopecks,status,created_at")
        .order("created_at",{ascending:false}).order("id",{ascending:false}).limit(100);
      if(error)throw error;
      const rows=data??[];
      setOrders(rows);setOrdersHasMore(rows.length===100);setOrderTargets({});
      const customerIds=[...new Set(rows.map((order:any)=>order.customer_id))];
      if(customerIds.length){
        const {data:profiles,error:profilesError}=await supabase.from("profiles").select("id,public_number").in("id",customerIds);
        if(profilesError)throw new Error("Заказы загружены, но не удалось получить короткие номера клиентов: "+"внутренняя ошибка");
        setCustomerNumbers(Object.fromEntries((profiles??[]).map((profile:any)=>[profile.id,profile.public_number])));
      } else setCustomerNumbers({});
    } catch(error) {
      setOrdersError("Не удалось загрузить заказы: "+("внутренняя ошибка"));
      setOrders([]);
      setOrdersHasMore(false);
    } finally {setOrdersLoading(false);}
  };
  const loadRefunds = async()=>{
    if(!supabase){setRefundsError("Нет подключения к Supabase.");return;}
    setRefundsLoading(true);setRefundsError("");
    try{
      const {data,error}=await supabase.from("order_refunds")
        .select("id,order_id,customer_id,amount_kopecks,overpayment_kopecks,savings_pot_reversal_status,savings_pot_cycle_id,cancellation_reason,status,refund_confirmation,created_at,completed_at")
        .order("created_at",{ascending:false}).limit(200);
      if(error)throw error;
      const rows=data??[];
      const ids=[...new Set(rows.map((item:any)=>item.order_id))];
      const orderResult=ids.length?await supabase.from("orders").select("id,public_number,gigabytes,status").in("id",ids):{data:[],error:null};
      if(orderResult.error)throw orderResult.error;
      const orderMap=Object.fromEntries((orderResult.data??[]).map((item:any)=>[item.id,item]));
      setRefunds(rows.map((item:any)=>({...item,order:orderMap[item.order_id]??null})));
    }catch{
      setRefundsError("Не удалось загрузить ожидающие возвраты. Проверьте применение миграции 010 и права владельца.");
      setRefunds([]);
    }finally{setRefundsLoading(false);}
  };
  const completeRefund = async(refund:any)=>{
    if(!supabase||refundCompletingId)return;
    const confirmation=(refundConfirmationInputs[refund.order_id]??"").trim();
    if(confirmation.length<3||confirmation.length>500){
      setRefundMessages(old=>({...old,[refund.order_id]:"Укажите подтверждение фактического перевода денег (3–500 символов)."}));return;
    }
    setRefundCompletingId(refund.order_id);
    setRefundMessages(old=>({...old,[refund.order_id]:""}));
    try{
      const {error}=await supabase.rpc("owner_mark_order_refund_completed",{
        p_order_id:refund.order_id,p_refund_confirmation:confirmation
      });
      if(error)throw error;
      let deliveryMessage="Возврат отмечен выполненным. Уведомление доступно покупателю в приложении.";
      try{
        const delivery=await supabase.functions.invoke("send-order-notification",{body:{orderId:refund.order_id,status:"refunded"}});
        if(delivery.error||delivery.data?.delivery==="failed")deliveryMessage+=" Telegram не доставил сообщение; повторите отправку из истории уведомлений заказа.";
        else if(delivery.data?.delivery==="not_linked")deliveryMessage+=" Покупатель не подключил Telegram-бота.";
        else if(delivery.data?.delivery==="sent")deliveryMessage+=" Telegram-уведомление отправлено.";
      }catch{deliveryMessage+=" Не удалось проверить доставку Telegram.";}
      setRefundMessages(old=>({...old,[refund.order_id]:deliveryMessage}));
      setRefundConfirmationInputs(old=>({...old,[refund.order_id]:""}));
      await loadRefunds();
      void loadOrders();
    }catch{
      setRefundMessages(old=>({...old,[refund.order_id]:"Не удалось подтвердить возврат. Убедитесь, что деньги уже фактически отправлены."}));
    }finally{setRefundCompletingId("");}
  };
  useEffect(()=>{if(activeAdminSection==="refunds")void loadRefunds();},[activeAdminSection]);
  const loadMoreOrders = async()=>{
    if(!supabase||ordersLoadingMore||!ordersHasMore||orders.length===0)return;
    setOrdersLoadingMore(true);setOrdersError("");
    try {
      const cursor=orders[orders.length-1];
      const {data,error}=await supabase.from("orders")
        .select("id,public_number,customer_id,supplier_id,package_id,gigabytes,amount_kopecks,status,created_at")
        .or(`created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`)
        .order("created_at",{ascending:false}).order("id",{ascending:false}).limit(100);
      if(error)throw error;
      const rows=data??[];
      setOrders(old=>[...old,...rows]);
      setOrdersHasMore(rows.length===100);
      const customerIds=[...new Set(rows.map((order:any)=>order.customer_id).filter((id:string)=>customerNumbers[id]===undefined))];
      if(customerIds.length){
        const {data:profiles,error:profilesError}=await supabase.from("profiles").select("id,public_number").in("id",customerIds);
        if(profilesError)throw new Error("Заказы загружены, но не удалось получить номера клиентов: "+"внутренняя ошибка");
        setCustomerNumbers(old=>({...old,...Object.fromEntries((profiles??[]).map((profile:any)=>[profile.id,profile.public_number]))}));
      }
    } catch(error) {
      setOrdersError("Не удалось загрузить следующие заказы: "+("внутренняя ошибка"));
    } finally {setOrdersLoadingMore(false);}
  };
  const loadPublicNameRequests=async()=>{
    if(!supabase){setPublicNameReviewMessage("Нет подключения к базе данных.");return;}
    setPublicNameRequestsLoading(true);setPublicNameReviewMessage("");
    try{
      const {data,error}=await supabase.rpc("owner_public_name_requests");
      if(error)throw error;
      setPublicNameRequests(Array.isArray(data)?data:[]);
    }catch{setPublicNameReviewMessage("Не удалось загрузить запросы имён. Проверьте применение миграции модерации.");}
    finally{setPublicNameRequestsLoading(false);}
  };
  const reviewPublicName=(request:any,approve:boolean)=>{
    if(!supabase||publicNameReviewBusy)return;
    if(!approve){
      setReasonDialogValue("");
      setReasonDialog({title:"Отклонить публичное имя",description:"Укажите понятную покупателю причину. Она будет отправлена в Telegram.",placeholder:"Причина отклонения…",min:3,max:500,confirmLabel:"Отклонить имя",onSubmit:(value)=>void submitPublicNameReview(request,false,value)});
      return;
    }
    void submitPublicNameReview(request,true,"");
  };
  const submitPublicNameReview=async(request:any,approve:boolean,reason:string)=>{
    if(!supabase||publicNameReviewBusy)return;
    setPublicNameReviewBusy(request.id);setPublicNameReviewMessage("");
    try{
      const {data,error}=await supabase.rpc("owner_review_public_name",{p_request_id:request.id,p_approve:approve,p_reason:approve?null:reason});
      if(error)throw error;
      setPublicNameRequests(old=>old.filter(item=>item.id!==request.id));
      let notice=await supabase.functions.invoke("notify-public-name",{body:{action:"decision",requestId:request.id}});
      if(notice.error||notice.data?.delivery==="failed"){
        await new Promise(resolve=>setTimeout(resolve,1200));
        notice=await supabase.functions.invoke("notify-public-name",{body:{action:"decision",requestId:request.id}});
      }
      const delivery=notice.data?.delivery;
      setPublicNameReviewMessage(approve?"Имя одобрено. Старое имя заменено новым.":"Имя отклонено, причина сохранена.");
      if(notice.error||delivery==="failed"||delivery==="not_linked"){
        setPublicNameReviewMessage(delivery==="not_linked"
          ? "Решение сохранено, но Telegram покупателя не подключён. Карточка уведомления сохранена в приложении."
          : approve?"Имя одобрено, но Telegram не подтвердил отправку сообщения. Карточка уведомления сохранена в приложении."
          :"Имя отклонено, причина сохранена, но Telegram не подтвердил отправку сообщения. Карточка уведомления сохранена в приложении.");
      }
    }catch{setPublicNameReviewMessage("Не удалось обработать запрос. Обновите список и повторите.");}
    finally{setPublicNameReviewBusy("");}
  };
  const loadCustomers = async()=>{
    if(!supabase){setCustomersError("Нет подключения к Supabase.");setCustomersLoading(false);return;}
    setCustomersLoading(true);setCustomersError("");
    try {
      const {data,error}=await supabase.from("profiles").select("id,telegram_id,telegram_username,telegram_chat_id,telegram_linked_at,display_name,public_number,created_at").eq("role","customer").order("created_at",{ascending:false}).limit(300);
      if(error)throw error;
      setCustomers(data??[]);
    } catch(error) {
      setCustomersError("Не удалось загрузить покупателей: "+("внутренняя ошибка"));
      setCustomers([]);
    } finally {setCustomersLoading(false);}
  };
  const refreshBroadcastRecipients=async()=>{
    if(!supabase)return;
    setBroadcastBusy("preview");setBroadcastError("");setBroadcastResult("");
    const {data,error}=await supabase.functions.invoke("telegram-broadcast",{body:{action:"preview",message:telegramHtmlToText(broadcastMessage).trim()||"Проверка"}});
    if(error||!data?.ok)setBroadcastError("Не удалось посчитать получателей. Попробуйте позже.");
    else setBroadcastRecipients(Number(data.recipients??0));
    setBroadcastBusy("");
  };
  const applyBroadcastFormat=(tag:string)=>{
    const editor=broadcastEditorRef.current;if(!editor)return;
    const start=editor.selectionStart,end=editor.selectionEnd,selected=editor.value.slice(start,end),open="<"+tag+">",close="</"+tag+">",inner=selected||"текст";
    editor.setRangeText(open+inner+close,start,end,"select");setBroadcastMessage(editor.value);editor.focus();editor.setSelectionRange(start+open.length,start+open.length+inner.length);
  };
  const addBroadcastLink=()=>{
    const editor=broadcastEditorRef.current;if(!editor)return;const start=editor.selectionStart,end=editor.selectionEnd,selected=editor.value.slice(start,end);
    const url=window.prompt("Введите ссылку (https://…)");if(!url||!/^https?:\/\//i.test(url))return;
    const label=selected||url;editor.setRangeText(`<a href="${url.replace(/&/g,"&amp;").replace(/"/g,"&quot;")}">${label}</a>`,start,end,"select");setBroadcastMessage(editor.value);editor.focus();
  };
  const chooseBroadcastImage=(file:File|null)=>{
    if(!file){setBroadcastImage(null);setBroadcastImagePreview("");return;}
    if(!["image/jpeg","image/png","image/webp"].includes(file.type)){setBroadcastError("Выберите изображение JPG, PNG или WebP.");return;}
    if(file.size>10*1024*1024){setBroadcastError("Размер изображения не должен превышать 10 МБ.");return;}
    const reader=new FileReader();reader.onload=()=>{setBroadcastImage(file);setBroadcastImagePreview(String(reader.result||""));setBroadcastError("");};reader.onerror=()=>setBroadcastError("Не удалось прочитать изображение.");reader.readAsDataURL(file);
  };
  const uploadBroadcastImage=async()=>{
    if(!supabase||!broadcastImage)return null;const {data:userData,error:userError}=await supabase.auth.getUser();if(userError||!userData.user)throw new Error("Не удалось проверить владельца.");
    const ext=broadcastImage.type==="image/png"?"png":broadcastImage.type==="image/webp"?"webp":"jpg",path=`${userData.user.id}/${crypto.randomUUID()}.${ext}`;
    const {error}=await supabase.storage.from("broadcast-media").upload(path,broadcastImage,{contentType:broadcastImage.type,upsert:false});if(error)throw error;return path;
  };
  const sendBroadcastTest=async()=>{
    if(!supabase||broadcastBusy||(!telegramHtmlToText(broadcastMessage).trim()&&!broadcastImage))return;setBroadcastBusy("test");setBroadcastError("");setBroadcastResult("");
    try{const imagePath=await uploadBroadcastImage();const {data,error}=await supabase.functions.invoke("telegram-broadcast",{body:{action:"test",message:sanitizeTelegramHtml(broadcastMessage),imagePath}});if(error||!data?.ok)throw new Error("Не удалось отправить тест. Проверьте настройки и попробуйте ещё раз.");setBroadcastResult("Тестовый пост отправлен владельцу в Telegram.");}
    catch(error){setBroadcastError(error instanceof Error?error.message:"Не удалось отправить тест.");}finally{setBroadcastBusy("");}
  };
  const loadBroadcastHistory=async()=>{
    if(!supabase)return;
    setBroadcastHistoryLoading(true);
    try{
      const {data,error}=await supabase.functions.invoke("telegram-broadcast",{body:{action:"history"}});
      if(error||!data?.ok)throw new Error("Не удалось загрузить историю рассылок. Попробуйте позже.");
      setBroadcastHistory(data.campaigns??[]);setBroadcastDirectHistory(data.directMessages??[]);
    }catch(error){setBroadcastError(error instanceof Error?"внутренняя ошибка":"Не удалось загрузить историю рассылок.");}
    finally{setBroadcastHistoryLoading(false);}
  };
  const resumeBroadcast=async(campaignId:string)=>{
    if(!supabase||broadcastBusy)return;
    setBroadcastBusy("send");setBroadcastError("");setBroadcastResult("");
    try{
      const {data,error}=await supabase.functions.invoke("telegram-broadcast",{body:{action:"resume",campaignId}});
      if(error||!data?.ok)throw new Error("Не удалось продолжить рассылку. Попробуйте позже.");
      setBroadcastResult(data.hasMore
        ? `Обработана часть рассылки: отправлено ${data.sent} из ${data.total}. Осталось в очереди: ${data.pending}. Можно продолжить ещё раз.`
        : `Рассылка завершена. Отправлено: ${data.sent}. Не доставлено: ${data.failed}. Всего: ${data.total}.`);
      await loadBroadcastHistory();
    }catch(error){setBroadcastError(error instanceof Error?"внутренняя ошибка":"Не удалось продолжить рассылку.");}
    finally{setBroadcastBusy("");}
  };
  const sendBroadcastDirect=async()=>{
    const recipient=customers.find(customer=>customer.id===broadcastCustomerId);
    const plain=telegramHtmlToText(broadcastMessage).trim();
    if(!supabase||broadcastDirectBusy||!recipient||!recipient.telegram_chat_id||(!plain&&!broadcastImage)||telegramHtmlToText(broadcastMessage).length>(broadcastImage?1024:4096))return;
    const recipientName=recipient.display_name||(recipient.telegram_username?"@"+recipient.telegram_username:publicId("USR",recipient.public_number??0));
    if(!window.confirm(`Отправить личное сообщение покупателю ${recipientName}? Сообщение получит только этот покупатель.`))return;
    setBroadcastDirectBusy(true);setBroadcastError("");setBroadcastResult("");
    try{
      const imagePath=await uploadBroadcastImage();
      const {data,error}=await supabase.functions.invoke("telegram-broadcast",{body:{action:"direct",recipientId:recipient.id,message:sanitizeTelegramHtml(broadcastMessage),imagePath}});
      if(error||!data?.ok)throw new Error(data?.error||"Не удалось отправить личное сообщение. Проверьте подключение Telegram покупателя.");
      setBroadcastResult(`Сообщение отправлено покупателю ${recipientName}.`);
      setBroadcastImage(null);setBroadcastImagePreview("");if(broadcastEditorRef.current)broadcastEditorRef.current.value="";setBroadcastMessage("");
    }catch(error){setBroadcastError(error instanceof Error?error.message:"Не удалось отправить личное сообщение.");}
    finally{setBroadcastDirectBusy(false);}
  };
  const sendBroadcast=async()=>{
    const plainLength=telegramHtmlToText(broadcastMessage).length;if(!supabase||broadcastBusy||(!telegramHtmlToText(broadcastMessage).trim()&&!broadcastImage)||plainLength>(broadcastImage?1024:4096))return;
    if(!window.confirm(`Отправить пост${broadcastImage?" с изображением":""} всем ${broadcastRecipients??"доступным"} покупателям, подключившим бота? Отменить рассылку после запуска нельзя.`))return;
    setBroadcastBusy("send");setBroadcastError("");setBroadcastResult("");
    try{const imagePath=await uploadBroadcastImage();const {data,error}=await supabase.functions.invoke("telegram-broadcast",{body:{action:"send",message:sanitizeTelegramHtml(broadcastMessage),imagePath,requestId:crypto.randomUUID()}});
      if(error||!data?.ok)throw new Error("Не удалось выполнить рассылку. Проверьте статус в истории и попробуйте позже.");
      setBroadcastResult(data.hasMore?`Первая часть отправлена: ${data.sent} из ${data.total}. В очереди осталось: ${data.pending}. Продолжите рассылку в истории ниже.`:`Рассылка завершена. Отправлено: ${data.sent}. Не доставлено: ${data.failed}. Всего получателей: ${data.total}.`);
      setBroadcastImage(null);setBroadcastImagePreview("");if(broadcastEditorRef.current)broadcastEditorRef.current.value="";setBroadcastMessage("");await loadBroadcastHistory();
    }catch(error){setBroadcastError(error instanceof Error?error.message:"Не удалось выполнить рассылку.");}finally{setBroadcastBusy("");}
  };
  const ensureSectionLoaded=(section:string)=>{
    if(loadedAdminSections.current.has(section))return;
    loadedAdminSections.current.add(section);
    if(section==="orders")void loadOrders();
    if(section==="customers")void loadCustomers();
    if(section==="public_names")void loadPublicNameRequests();
    if(section==="promos"){void loadPromos();if(!loadedAdminSections.current.has("customers")){loadedAdminSections.current.add("customers");void loadCustomers();}}
    if(section==="reviews"){void loadReviews();void loadHistoricalReviews();}
    if(section==="telegram")void checkTelegramWebhook();
    if(section==="broadcast"){void loadBroadcastHistory();void loadCustomers();}
  };
  useEffect(()=>{void loadStats();},[]);
  useEffect(()=>{
    if(!reviewsSectionOpen)return;
    const timer=window.setInterval(()=>{void loadReviews();},30000);
    return ()=>window.clearInterval(timer);
  },[reviewsSectionOpen]);
  useEffect(()=>{
    if(activeAdminSection!=="public_names")return;
    void loadPublicNameRequests();
    const timer=window.setInterval(()=>{void loadPublicNameRequests();},15000);
    return ()=>window.clearInterval(timer);
  },[activeAdminSection]);
  useEffect(()=>{
    if(!supplierSectionOpen || !selected || !supabase) return;
    let active=true;
    setName(selected.name); setDescription(selected.role); setRestockDay(String(selected.restockDay ?? "")); setMessage("");
    setPrices(Object.fromEntries(packages.map(p=>[p.gb,String(selected.prices[p.gb] ?? "")])));
    setLoading(true);
    void supabase.from("supplier_inventory").select("total_gb,reserved_gb").eq("supplier_id",selected.id).single()
      .then(({data,error})=>{
        if(!active)return;
        if(error){setMessage("Не удалось загрузить остаток: "+"внутренняя ошибка");}
        else {setTotalGb(data.total_gb);setReservedGb(data.reserved_gb);}
        setLoading(false);
      },(error:unknown)=>{
        if(!active)return;
        setMessage("Не удалось загрузить остаток: "+("внутренняя ошибка"));
        setLoading(false);
      });
    return ()=>{active=false;};
  },[supplierSectionOpen,supplierId,suppliers,packages]);
  const save = async()=>{
    if(!selected || !supabase || saving)return;
    const total=Number(totalGb);
    if(!Number.isInteger(total)||total<reservedGb){setMessage("Общий остаток должен быть целым числом и не меньше уже зарезервированного объёма.");return;}
    const priceRows=[];
    for(const p of packages){
      const raw=prices[p.gb]?.trim() ?? "";
      const value=Number(raw.replace(",","."));
      if(!raw||!Number.isFinite(value)||value<0){setMessage("Проверьте цену для пакета "+p.gb+" ГБ.");return;}
      priceRows.push({supplier_id:selected.id,package_id:p.id,price_kopecks:Math.round(value*100),is_active:true,updated_at:new Date().toISOString()});
    }
    setSaving(true);setMessage("");
    try{
      const dayValue=restockDay===""?null:Number(restockDay);
      if(dayValue!==null&&(!Number.isInteger(dayValue)||dayValue<1||dayValue>31)){setMessage("Укажите день месяца от 1 до 31.");return;}
      const {error:saveError}=await supabase.rpc("owner_save_supplier_catalog_with_restock_day",{
        p_supplier_id:selected.id,
        p_name:name.trim(),
        p_description:description.trim(),
        p_restock_day_of_month:dayValue,
        p_total_gb:total,
        p_prices:priceRows.map(({package_id,price_kopecks})=>({package_id,price_kopecks}))
      });
      if(saveError)throw saveError;
      setMessage("Изменения сохранены. Обновляю каталог…");
      window.setTimeout(()=>window.location.reload(),700);
    }catch(error){setMessage("Ошибка сохранения: "+("внутренняя ошибка"));}
    finally{setSaving(false);}
  };
  const allowedNext:Record<string,string[]> = {
    reserved:["awaiting_payment","cancelled"],
    awaiting_payment:["paid","cancelled"],
    paid:["transferring","cancelled"],
    transferring:["completed","cancelled"]
  };
  const statusLabels:Record<string,string> = {
    reserved:"Резерв",awaiting_payment:"Ожидает оплаты",paid:"Оплачен",
    transferring:"Передаётся",completed:"Завершён",cancelled:"Отменён",
    expired:"Закрыт владельцем",refunded:"Возвращён"
  };
  const retryOrderNotification = async(order:{id:string;status:string})=>{
    if(!supabase||retryingOrderNotification)return;
    setRetryingOrderNotification(order.id);
    setOrderNotificationMessages(old=>({...old,[order.id]:""}));
    try {
      const {data,error}=await supabase.functions.invoke("send-order-notification",{
        body:{orderId:order.id,status:order.status}
      });
      if(error)throw error;
      const messages:Record<string,string>={
        sent:"Уведомление отправлено в Telegram.",
        already_sent:"Уведомление уже было отправлено.",
        already_processing:"Отправка уже выполняется. Повторите проверку позже.",
        not_linked:"Telegram покупателя не подключён. Уведомление сохранено на сайте.",
        failed:"Telegram не доставил сообщение. Можно повторить попытку позже.",
        no_notification:"Для текущего статуса уведомление не найдено.",
        superseded:"Статус заказа уже изменился. Старое уведомление не отправлялось."
      };
      setOrderNotificationMessages(old=>({...old,[order.id]:messages[data?.delivery]??"Результат отправки не удалось определить."}));
    } catch {
      setOrderNotificationMessages(old=>({...old,[order.id]:"Не удалось запустить отправку. Попробуйте ещё раз."}));
    } finally {
      setRetryingOrderNotification("");
    }
  };
  const retryInitialOrderAlert = async(order:{id:string;status:string})=>{
    if(!supabase||retryingInitialOrderAlert||order.status!=="reserved")return;
    setRetryingInitialOrderAlert(order.id);
    setInitialOrderAlertMessages(old=>({...old,[order.id]:""}));
    try {
      let result=await supabase.functions.invoke("notify-owner-new-order",{body:{orderId:order.id}});
      const hasFailure=(data:any)=>data?.owner_delivery==="failed"||data?.buyer_delivery==="failed";
      if(result.error||hasFailure(result.data)){
        await new Promise(resolve=>setTimeout(resolve,1200));
        result=await supabase.functions.invoke("notify-owner-new-order",{body:{orderId:order.id}});
      }
      if(result.error)throw result.error;
      const label=(status:string|undefined)=>{
        const labels:Record<string,string>={
          sent:"отправлено",
          already_sent:"уже отправлено",
          failed:"ошибка — можно повторить",
          not_linked:"Telegram не подключён",
          already_processing:"отправка выполняется",
          superseded:"неактуально — статус заказа изменился"
        };
        return labels[status??""]??"статус не подтверждён";
      };
      setInitialOrderAlertMessages(old=>({...old,[order.id]:`Владелец: ${label(result.data?.owner_delivery)}. Покупатель: ${label(result.data?.buyer_delivery)}.`}));
    } catch {
      setInitialOrderAlertMessages(old=>({...old,[order.id]:"Не удалось проверить отправку. Повторите попытку позже."}));
    } finally {
      setRetryingInitialOrderAlert("");
    }
  };
  const saveReceivedAmount = async(order:any)=>{
    if(!supabase||savingReceivedAmount)return;
    const raw=receivedAmountInputs[order.id]??(order.received_amount_kopecks==null?"":(order.received_amount_kopecks/100).toFixed(2));
    const amount=Number(raw.replace(",", "."));
    if(!raw.trim()||!Number.isFinite(amount)||amount<=0||!/^\d+(?:[.,]\d{1,2})?$/.test(raw.trim())){
      setReceivedAmountMessages(old=>({...old,[order.id]:"Укажите фактически полученную сумму больше нуля, например 180 или 180,50."}));
      return;
    }
    const kopecks=Math.round(amount*100);
    setSavingReceivedAmount(order.id);
    setReceivedAmountMessages(old=>({...old,[order.id]:""}));
    try{
      const {data:result,error}=await supabase.rpc("owner_set_order_received_amount",{
        p_order_id:order.id,p_received_amount_kopecks:kopecks
      });
      if(error)throw error;
      setOrders(old=>old.map(item=>item.id===order.id?{...item,received_amount_kopecks:kopecks}:item));
      setReceivedAmountInputs(old=>({...old,[order.id]:(kopecks/100).toFixed(2)}));
      const overpayment=Math.max(0,kopecks-Number(order.amount_kopecks??0));
      setReceivedAmountMessages(old=>({...old,[order.id]:result?.status==="contribution_pending_name"
        ? `Сумма сохранена, переплата ${money(overpayment/100)} уже включена в копилку. Покупатель пока не участвует в розыгрыше: его имя ожидает одобрения владельца.`
        : result?.status==="public_name_required"
          ? `Сумма сохранена, переплата ${money(overpayment/100)} пока не включена в копилку: покупателю нужно отправить имя на проверку в профиле.`
        : result?.draw_completed
          ? `Сохранено. Переплата ${money(overpayment/100)} учтена. Копилка достигла цели — после проверки участников можно вручную начать розыгрыш.`
          : overpayment>0
            ? `Сохранено. Переплата ${money(overpayment/100)} учтена в копилке.`
            : "Сумма сохранена. Переплаты нет."
      }));
    }catch{
      setReceivedAmountMessages(old=>({...old,[order.id]:"Не удалось сохранить полученную сумму. Проверьте соединение и повторите."}));
    }finally{setSavingReceivedAmount("");}
  };
  const updateOrder=(orderId:string)=>{
    const target=orderTargets[orderId];
    if(!target||!supabase||updatingOrder)return;
    if(target==="cancelled"){
      setReasonDialogValue("");
      setReasonDialog({title:"Отменить заказ",description:"Причина будет отправлена покупателю. Для оплаченного заказа перед отменой обязательно зафиксируйте фактически полученную сумму в карточке заказа. Не указывайте в причине телефоны, адреса и другие личные данные.",placeholder:"Укажите причину отмены…",min:1,max:1000,confirmLabel:"Отменить заказ",onSubmit:(value)=>void updateOrderWithReason(orderId,value)});
      return;
    }
    void updateOrderWithReason(orderId,"");
  };
  const updateOrderWithReason=async(orderId:string,reasonInput:string)=>{
    const target=orderTargets[orderId];
    if(!target||!supabase||updatingOrder)return;
    const reason=reasonInput.trim();
    if(target==="cancelled"&&!reason){setOrdersError("Для отмены заказа необходимо указать причину.");return;}
    if(reason.length>1000){setOrdersError("Причина не должна превышать 1000 символов.");return;}
    setUpdatingOrder(orderId);setOrdersError("");
    let statusSaved=false;
    try {
      const {error}=await supabase.rpc("owner_update_order_status",{
        p_order_id:orderId,p_new_status:target,p_reason:reason||null
      });
      if(error)throw error;
      statusSaved=true;
      try {
        let deliveryResult=await supabase.functions.invoke("send-order-notification",{body:{orderId,status:target}});
        if(deliveryResult.error||deliveryResult.data?.delivery==="failed"){
          await new Promise(resolve=>setTimeout(resolve,1200));
          deliveryResult=await supabase.functions.invoke("send-order-notification",{body:{orderId,status:target}});
        }
        const {data:delivery,error:deliveryError}=deliveryResult;
        if(deliveryError)setOrdersError("Статус сохранён. Не удалось запустить отправку Telegram: "+"внутренняя ошибка");
        else if(delivery?.delivery==="not_linked")setOrdersError("Статус сохранён. Покупатель ещё не подключил Telegram-бота; уведомление осталось в истории сайта.");
        else if(delivery?.delivery==="failed")setOrdersError("Статус сохранён, но Telegram не доставил сообщение. Уведомление осталось в истории сайта.");
      } catch(error) {
        setOrdersError("Статус сохранён, но не удалось проверить отправку Telegram: "+("внутренняя ошибка"));
      }
      try { await loadOrders(); }
      catch(error) { setOrdersError("Статус сохранён, но список заказов не обновился: "+("внутренняя ошибка")); }
    } catch(error) {
      const detail=error instanceof Error?error.message:"";
      const safeMessage=detail.includes("Сначала зафиксируйте фактически полученную сумму оплаты")
        ?"Перед переводом заказа в статус «Оплачен» укажите фактически полученную сумму в карточке заказа."
        :detail.includes("Сначала зафиксируйте фактически полученную сумму")
          ?"Перед отменой оплаченного заказа укажите фактически полученную сумму в карточке заказа."
          :"внутренняя ошибка";
      setOrdersError(statusSaved
        ? "Статус сохранён, но возникла ошибка после сохранения: "+safeMessage
        : "Статус заказа не изменён: "+safeMessage);
      if(statusSaved)void loadOrders();
    } finally {setUpdatingOrder("");}
  };
  // Query Telegram's registered webhook instead of assuming that setup succeeded.
  const checkTelegramWebhook=async()=>{
    if(!supabase)return;
    setBotWebhookStatus("checking");
    const {data,error}=await supabase.functions.invoke("telegram-webhook-setup",{body:{action:"status"}});
    if(error||!data?.ok){
      setBotWebhookStatus("error");
      setBotSetupMessage("Не удалось проверить подключение: "+("Не удалось выполнить операцию. Попробуйте позже."));
      return;
    }
    setBotWebhookStatus(data.connected?"connected":"disconnected");
    setBotSetupMessage(data.lastError ? "Последняя ошибка Telegram: "+data.lastError : "");
  };
  const setupTelegramBot=async()=>{
    if(!supabase||botSetupBusy)return;
    setBotSetupBusy(true);setBotSetupMessage("");
    const {data,error}=await supabase.functions.invoke("telegram-webhook-setup",{body:{}});
    if(error||!data?.ok){
      setBotSetupMessage("Не удалось подключить бота: "+("Не удалось выполнить операцию. Попробуйте позже."));
      setBotWebhookStatus("error");
    } else {
      setBotSetupMessage(data?.message||"Webhook Telegram подключён.");
      setBotWebhookStatus("connected");
    }
    setBotSetupBusy(false);
  };
  const exportOrdersXlsx=async()=>{
    if(!supabase||ordersExportBusy)return;
    setOrdersExportBusy(true);setOrdersExportMessage("");
    try{
      const {data:userData,error:userError}=await supabase.auth.getUser();
      if(userError||!userData.user)throw userError||new Error("Не удалось определить аккаунт владельца.");
      const allOrders:any[]=[];
      let cursor:any=null;
      for(;;){
        let query=supabase.from("orders")
          .select("id,public_number,customer_id,supplier_id,package_id,gigabytes,amount_kopecks,status,created_at");
        if(cursor)query=query.or(`created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`);
        const {data,error}=await query
          .order("created_at",{ascending:false}).order("id",{ascending:false}).limit(500);
        if(error)throw error;
        const batch=data??[];
        allOrders.push(...batch);
        if(batch.length<500)break;
        cursor=batch[batch.length-1];
      }
      const customerIds=[...new Set(allOrders.map(order=>order.customer_id).filter(Boolean))] as string[];
      const customerNumberMap:Record<string,number>={};
      for(let offset=0;offset<customerIds.length;offset+=200){
        const ids=customerIds.slice(offset,offset+200);
        const {data:profiles,error:profilesError}=await supabase.from("profiles").select("id,public_number").in("id",ids);
        if(profilesError)throw new Error("Не удалось получить номера клиентов для экспорта: "+"внутренняя ошибка");
        for(const profile of profiles??[])customerNumberMap[profile.id]=profile.public_number;
      }
      const queryText=orderSearch.trim().toLocaleLowerCase("ru-RU");
      const exportOrders=allOrders.filter(order=>{
        const isArchived=["completed","cancelled","expired","refunded"].includes(order.status);
        const matchesView=orderView==="archive"?isArchived:!isArchived;
        const matchesStatus=matchesView&&(orderStatusFilter==="all"||order.status===orderStatusFilter);
        const supplier=suppliers.find(item=>item.id===order.supplier_id);
        const supplierName=supplier?.name??"";
        const packageNumber=packages.find(item=>item.id===order.package_id)?.publicNumber??0;
        const customerNumber=customerNumberMap[order.customer_id]??0;
        const matchesSearch=!queryText||[
          publicId("ORD",order.public_number),order.id,publicId("USR",customerNumber),
          order.customer_id,supplierName,publicId("SUP",supplier?.publicNumber??0,4),
          publicId("PKG",packageNumber,4),String(order.gigabytes),
          String(order.amount_kopecks/100)
        ].some(value=>String(value).toLocaleLowerCase("ru-RU").includes(queryText));
        return matchesStatus&&matchesSearch;
      });
      if(exportOrders.length===0)throw new Error("По текущему поиску и фильтру заказов не найдено.");
      const XLSX=await import("xlsx");
      const rows=[
        ["Номер заказа","Дата создания","Клиент","Поставщик","Объём, ГБ","Сумма, ₽","Статус","ID заказа"],
        ...exportOrders.map(order=>[
          publicId("ORD",order.public_number),
          new Date(order.created_at).toLocaleString("ru-RU"),
          publicId("USR",customerNumberMap[order.customer_id]??0),
          suppliers.find(item=>item.id===order.supplier_id)?.name??order.supplier_id,
          Number(order.gigabytes),
          Number((order.amount_kopecks/100).toFixed(2)),
          statusLabels[order.status]??order.status,
          order.id
        ])
      ];
      const worksheet=XLSX.utils.aoa_to_sheet(rows);
      worksheet["!cols"]=[{wch:18},{wch:22},{wch:16},{wch:26},{wch:14},{wch:16},{wch:22},{wch:38}];
      if(worksheet["!ref"])worksheet["!autofilter"]={ref:worksheet["!ref"]};
      const workbook=XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook,worksheet,"Заказы");
      const output=XLSX.write(workbook,{bookType:"xlsx",type:"array",cellStyles:true});
      const filename="t2-giga-orders-"+new Date().toISOString().slice(0,10)+".xlsx";
      const ownerPath=userData.user.id+"/orders-export.xlsx";
      const file=new Blob([output],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
      const {error:uploadError}=await supabase.storage.from("exports").upload(ownerPath,file,{
        contentType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",upsert:true
      });
      if(uploadError)throw uploadError;
      const {data:signedData,error:signedError}=await supabase.storage.from("exports").createSignedUrl(ownerPath,600,{download:filename});
      if(signedError||!signedData?.signedUrl)throw signedError||new Error("Не удалось подготовить ссылку для скачивания.");
      const successMessage=`Выгружено заказов: ${exportOrders.length}. `;
      const webApp=window.Telegram?.WebApp;
      if(webApp?.downloadFile){
        webApp.downloadFile({url:signedData.signedUrl,file_name:filename},(accepted)=>{
          setOrdersExportMessage(accepted?successMessage+"Telegram принял XLSX-файл для скачивания.":"Скачивание отменено в Telegram.");
          setOrdersExportBusy(false);
        });
      }else if(webApp?.openLink){
        webApp.openLink(signedData.signedUrl);
        setOrdersExportMessage(successMessage+"Ссылка на XLSX-файл открыта в Telegram.");
        setOrdersExportBusy(false);
      }else{
        window.open(signedData.signedUrl,"_blank","noopener,noreferrer");
        setOrdersExportMessage(successMessage+"Ссылка на XLSX-файл открыта в новой вкладке.");
        setOrdersExportBusy(false);
      }
    }catch(error){
      setOrdersExportMessage("Ошибка экспорта: "+(error instanceof Error?"внутренняя ошибка":"не удалось подготовить XLSX-файл."));
      setOrdersExportBusy(false);
    }
  };
  const isPromoCompleted=(promo:any)=>{
    const now=Date.now();
    return !promo.is_active||(promo.ends_at&&new Date(promo.ends_at).getTime()<=now)||(promo.max_uses!==null&&Number(promo.uses_count)>=Number(promo.max_uses));
  };
  const activePromos=promos.filter(promo=>!isPromoCompleted(promo));
  const filteredCustomers=customers.filter(customer=>{
    const q=customerSearch.trim().replace(/^@/,"").toLocaleLowerCase("ru-RU");
    return !q || [customer.display_name??"",customer.telegram_username??"",String(customer.telegram_id??""),publicId("USR",customer.public_number??0)].some(value=>String(value).toLocaleLowerCase("ru-RU").includes(q));
  });
  const activeOrdersCount=orders.filter(order=>!["completed","cancelled","expired","refunded"].includes(order.status)).length;
  const archivedOrdersCount=orders.length-activeOrdersCount;
  const filteredOrders=orders.filter(order=>{
    const isArchived=["completed","cancelled","expired","refunded"].includes(order.status);
    const matchesView=orderView==="archive"?isArchived:!isArchived;
    const matchesStatus=matchesView&&(orderStatusFilter==="all"||order.status===orderStatusFilter);
    const supplierName=suppliers.find(s=>s.id===order.supplier_id)?.name??"";
    const query=orderSearch.trim().toLocaleLowerCase("ru-RU");
    const matchesSearch=!query||[publicId("ORD",order.public_number),order.id,publicId("USR",customerNumbers[order.customer_id]??0),order.customer_id,supplierName,publicId("SUP",suppliers.find(s=>s.id===order.supplier_id)?.publicNumber??0,4),publicId("PKG",packages.find(p=>p.id===order.package_id)?.publicNumber??0,4),String(order.gigabytes),String(order.amount_kopecks/100)].some(value=>String(value).toLocaleLowerCase("ru-RU").includes(query));
    return matchesStatus&&matchesSearch;
  });
  return <><style>{`
    .admin-stats-grid{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:14px 0}\n    .admin-stats-panel{margin:14px 0;padding:16px;border:1px solid var(--border,#26352d);border-radius:16px;background:var(--surface,#101813)}\n    .admin-stats-panel .admin-orders-heading{margin-bottom:12px}\n    .admin-stats-grid .metric{display:flex;flex-direction:row;align-items:baseline;gap:5px;min-width:0;padding:7px 10px;border:1px solid var(--border,#26352d);border-radius:9px;background:var(--surface,#101813);font-size:12px;white-space:nowrap}.admin-stats-grid .metric span:after{content:" |";opacity:.65}.admin-stats-grid .metric b{font-size:14px;font-weight:700}\n    @media(max-width:520px){.admin-stats-grid{gap:6px}.admin-stats-grid .metric{padding:6px 8px;font-size:11px}.admin-stats-grid .metric b{font-size:13px}}\n    .admin-section{margin:14px 0;border:1px solid var(--border,#26352d);border-radius:16px;overflow:hidden;background:var(--surface,#101813)}
    .admin-section-nav{margin:14px 0}
    .admin-section-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
    .admin-section-card{display:flex;flex-direction:column;align-items:flex-start;gap:7px;text-align:left;padding:16px;min-height:112px;border:1px solid var(--border,#26352d);border-radius:14px;background:var(--surface,#101813);color:var(--text,#fff);cursor:pointer;transition:border-color .18s,transform .18s}
    .admin-section-card:hover{border-color:var(--accent,#A7FC00);transform:translateY(-1px)}
    .admin-section-card:focus-visible,.admin-section-nav>.button:focus-visible{outline:2px solid var(--accent,#A7FC00);outline-offset:3px}
    .admin-section-icon{display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;background:rgba(167,252,0,.1);color:var(--accent,#A7FC00);flex:0 0 auto}
    .admin-section-card b{font-size:15px}
    .admin-section-page-title{display:flex;align-items:center;gap:10px}
    .admin-section-title-icon{width:32px;height:32px}
    .admin-section-card small{font-size:12px;opacity:.7}
    .admin-section-page-title{margin:14px 0}
    @media(max-width:360px){.admin-section-grid{grid-template-columns:1fr}}
    .admin-section>summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:17px;pointer-events:none;min-height:64px}
    .admin-section>summary::-webkit-details-marker{display:none}
    .admin-section>summary:after{content:none}
    .admin-section>summary span:first-child{display:flex;flex-direction:column;gap:4px}
    .admin-section>summary b{font-size:16px}
    .admin-section>summary small{font-size:12px;opacity:.7}
    .admin-section-count{font-size:13px;opacity:.75}
    .admin-section>.admin-editor{margin:0;border:0;border-top:1px solid var(--border,#26352d);border-radius:0}
  `}</style>{reasonDialog&&<div className="admin-dialog-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setReasonDialog(null);}}>
      <section className="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-dialog-title">
        <div className="admin-dialog-heading"><span className="admin-dialog-mark"><ShieldCheck size={19}/></span><div><h2 id="admin-dialog-title">{reasonDialog.title}</h2><p>{reasonDialog.description}</p></div></div>
        <label className="admin-field admin-dialog-field">Причина
          <textarea className="admin-input admin-dialog-textarea" autoFocus value={reasonDialogValue} onChange={event=>setReasonDialogValue(event.target.value)} placeholder={reasonDialog.placeholder} maxLength={reasonDialog.max} rows={5}/>
          <small className="hint">{reasonDialogValue.trim().length}/{reasonDialog.max} символов · минимум {reasonDialog.min}</small>
        </label>
        <div className="admin-dialog-actions"><button type="button" className="button button-outline" onClick={()=>setReasonDialog(null)}>Назад</button><button type="button" className="button button-primary" disabled={reasonDialogValue.trim().length<reasonDialog.min||reasonDialogValue.trim().length>reasonDialog.max} onClick={()=>{const value=reasonDialogValue.trim();const submit=reasonDialog.onSubmit;setReasonDialog(null);submit(value);}}>{reasonDialog.confirmLabel}</button></div>
      </section>
    </div>}<SectionTitle eyebrow="ЗАКРЫТЫЙ РАЗДЕЛ" title="Панель владельца" description="Выберите отдельный раздел для работы с настройками и данными."/>
    <div className="metric-grid"><Metric label="Поставщики" value={String(suppliers.length)}/><Metric label="Пакеты" value={String(packages.length)}/><Metric label="Доступ" value="OWNER"/></div>
    {activeAdminSection==="overview"&&<section className="admin-stats-panel">
      <div className="admin-orders-heading"><div><h2>Статистика T2 Giga</h2><p className="hint">Показатели загружены напрямую из базы данных.</p></div><button className="button button-outline small" disabled={statsLoading} onClick={()=>void loadStats()}>{statsLoading?"Обновляем…":"Обновить"}</button></div>
      {statsError&&<p className="admin-message admin-error" role="alert">{statsError}</p>}
      <div className="admin-stats-grid">
        <Metric label="Всего заказов" value={statsLoading?"…":String(stats.totalOrders)}/>
        <Metric label="Заказов сегодня" value={statsLoading?"…":String(stats.todayOrders)}/>
        <Metric label="Завершено" value={statsLoading?"…":String(stats.completedOrders)}/>
        <Metric label="Отменено / истекло" value={statsLoading?"…":String(stats.cancelledOrders)}/>
        <Metric label="Покупатели" value={statsLoading?"…":String(stats.customers)}/>
        <Metric label="Активные продавцы" value={statsLoading?"…":String(stats.suppliers)}/>
        <Metric label="Отзывы на проверке" value={statsLoading?"…":String(stats.pendingReviews)}/>
      </div>
    </section>}
    <div className="admin-section-nav">
      {activeAdminSection!=="overview"&&<button className="button button-outline small" onClick={()=>setActiveAdminSection("overview")}>← Все разделы</button>}
      {activeAdminSection==="overview"?<div className="admin-section-grid">
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("payments")}><span className="admin-section-icon"><ShieldCheck size={21}/></span><b>Настройки оплаты</b><small>Реквизиты и способы оплаты</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("telegram")}><span className="admin-section-icon"><Bell size={21}/></span><b>Telegram-уведомления</b><small>Подключение бота</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("broadcast")}><span className="admin-section-icon"><Send size={21}/></span><b>Рассылка</b><small>Массовые и личные сообщения</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("customers")}><span className="admin-section-icon"><Users size={21}/></span><b>Покупатели</b><small>Профили и Telegram</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("suppliers")}><span className="admin-section-icon"><Truck size={21}/></span><b>Поставщики</b><small>Цены и остатки</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("promos")}><span className="admin-section-icon"><Ticket size={21}/></span><b>Промокоды</b><small>Скидки и назначения</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("orders")}><span className="admin-section-icon"><ShoppingBag size={21}/></span><b>Заказы</b><small>В работе и архив</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("refunds")}><span className="admin-section-icon"><ClipboardList size={21}/></span><b>Возвраты</b><small>Ручные возвраты и история исполнения</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("partner_offers")}><span className="admin-section-icon"><Ticket size={21}/></span><b>Каталог партнёров</b><small>Предложения, цены и обложки</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("partner_orders")}><span className="admin-section-icon"><ShoppingBag size={21}/></span><b>Заказы промокодов</b><small>Покупки и отправка кодов</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("reviews")}><span className="admin-section-icon"><Star size={21}/></span><b>Отзывы</b><small>Модерация и публикация</small></button>
        <button className="admin-section-card" onClick={()=>setActiveAdminSection("public_names")}><span className="admin-section-icon"><Users size={21}/></span><b>Модерация имён</b><small>Публичные имена для розыгрышей</small></button>
      </div>:<h2 className="admin-section-page-title"><span className="admin-section-icon admin-section-title-icon">{({telegram:<Bell size={19}/>,broadcast:<Send size={19}/>,customers:<Users size={19}/>,suppliers:<Truck size={19}/>,promos:<Ticket size={19}/>,orders:<ShoppingBag size={19}/>,refunds:<ClipboardList size={19}/>,partner_offers:<Ticket size={19}/>,partner_orders:<ShoppingBag size={19}/>,reviews:<Star size={19}/>,public_names:<Users size={19}/>,payments:<ShieldCheck size={19}/>} as Record<string,React.ReactNode>)[activeAdminSection]}</span>{({telegram:"Telegram-уведомления",broadcast:"Рассылка",customers:"Покупатели",suppliers:"Поставщики",promos:"Промокоды",orders:"Заказы",refunds:"Возвраты",partner_offers:"Каталог партнёров",partner_orders:"Заказы промокодов",reviews:"Отзывы",public_names:"Модерация имён",payments:"Настройки оплаты"} as Record<string,string>)[activeAdminSection]}</h2>}
    </div>
    <details open={activeAdminSection==="payments"} style={{display:activeAdminSection==="payments"?"":"none"}} className="admin-section">
      <summary><span><b>Настройки оплаты</b><small>Реквизиты, доступные способы и текст покупателю</small></span><span className="admin-section-count"><ShieldCheck size={16}/></span></summary>
      <div className="help-block admin-editor">
        <p className="hint">Эти данные попадут в уведомление покупателя, когда вы переведёте заказ в статус «Ожидает оплаты». Изменения не меняют уже отправленные уведомления.</p>
        {paymentSettingsLoading&&<p className="hint">Загружаем настройки…</p>}
        <label className="admin-field">Номер для оплаты<input className="admin-input" value={paymentPhone} onChange={e=>setPaymentPhone(e.target.value)} maxLength={40} placeholder="Телефон или номер карты"/></label>
        <label className="admin-field">Способы оплаты — по одному на строку<textarea className="admin-input" rows={5} value={paymentMethods} onChange={e=>setPaymentMethods(e.target.value)} maxLength={1000}/></label>
        <label className="admin-field">Инструкция после оплаты<textarea className="admin-input" rows={7} value={paymentInstructions} onChange={e=>setPaymentInstructions(e.target.value)} maxLength={1500}/></label>
        {paymentSettingsError&&<p className="admin-message admin-error" role="alert">{paymentSettingsError}</p>}
        {paymentSettingsMessage&&<p className="admin-message" role="status">{paymentSettingsMessage}</p>}
        <div className="admin-actions">
          <button className="button button-outline" disabled={paymentSettingsLoading||paymentSettingsSaving} onClick={()=>void loadPaymentSettings()}>Обновить</button>
          <button className="button button-primary" disabled={paymentSettingsLoading||paymentSettingsSaving||!paymentPhone.trim()||!paymentMethods.trim()||!paymentInstructions.trim()} onClick={()=>void savePaymentSettings()}>{paymentSettingsSaving?"Сохраняем…":"Сохранить настройки оплаты"}</button>
        </div>
      </div>
    </details>
    <details open={activeAdminSection==="refunds"} style={{display:activeAdminSection==="refunds"?"":"none"}} className="admin-section" onToggle={e=>{if(e.currentTarget.open)void loadRefunds();}}>
      <summary><span><b>Возвраты</b><small>Ожидающие и выполненные возвраты по отменённым заказам</small></span><span className="admin-section-count"><ClipboardList size={16}/></span></summary>
      <div className="help-block admin-editor">
        <p className="hint">Сначала выполните полный перевод покупателю вне приложения. Затем укажите идентификатор операции или другое проверяемое подтверждение. До подтверждения возврата заказ остаётся «Отменён», после подтверждения — «Возвращён». Здесь сохраняется и история исполненных возвратов.</p>
        <div className="admin-orders-heading"><b>Записей о возвратах: {refunds.length} · ожидают: {refunds.filter(item=>item.status==="pending").length}</b><button className="button button-outline small" onClick={()=>void loadRefunds()} disabled={refundsLoading}>{refundsLoading?"Обновляем…":"Обновить"}</button></div>
        {refundsError&&<p className="admin-message admin-error" role="alert">{refundsError}</p>}
        {refundsLoading?<p className="hint">Загружаем возвраты…</p>:refunds.length===0?<p className="hint">Нет возвратов, ожидающих исполнения.</p>:<div className="admin-order-list">{refunds.map(refund=><article className="admin-order-card" key={refund.id}>
          <div className="admin-orders-heading"><div><b>{refund.order?.public_number?publicId("ORD",refund.order.public_number):"Заказ"}</b><p className="hint">{refund.order?.gigabytes??"—"} ГБ · возврат {money(refund.amount_kopecks/100)}{refund.overpayment_kopecks>0?` (переплата ${money(refund.overpayment_kopecks/100)})`:""} · отменён {new Date(refund.created_at).toLocaleString("ru-RU")}</p></div><span className="status-pill">{refund.status==="completed"?"Возвращён":"Ожидает возврата"}</span></div>
          <p className="hint">Причина отмены: {refund.cancellation_reason}</p>
          {refund.status==="completed"?<><p className="hint">Подтверждение: {refund.refund_confirmation} · выполнен {refund.completed_at?new Date(refund.completed_at).toLocaleString("ru-RU"):"—"}</p>{refund.savings_pot_reversal_status==="reversed"?<p className="hint">Переплата исключена из активной «Копилки».</p>:refund.savings_pot_reversal_status==="already_drawn"?<p className="hint">Взнос уже вошёл в завершённый розыгрыш; полный возврат профинансирован отдельно владельцем.</p>:null}</>:<>
            <label className="admin-field">Подтверждение фактического возврата<textarea className="admin-input" rows={2} maxLength={500} value={refundConfirmationInputs[refund.order_id]??""} onChange={e=>setRefundConfirmationInputs(old=>({...old,[refund.order_id]:e.target.value}))} placeholder="Например: перевод по операции №…"/></label>
            {refundMessages[refund.order_id]&&<p className="hint" role="status">{refundMessages[refund.order_id]}</p>}
            <button className="button button-primary small" disabled={refundCompletingId===refund.order_id||(refundConfirmationInputs[refund.order_id]??"").trim().length<3} onClick={()=>void completeRefund(refund)}>{refundCompletingId===refund.order_id?"Сохраняем…":"Подтвердить выполненный возврат"}</button>
          </>}
        </article>)}</div>}
      </div>
    </details>
    <details open={activeAdminSection==="telegram"} style={{display:activeAdminSection==="telegram"?"":"none"}} className="admin-section" onToggle={e=>{if(e.currentTarget.open)ensureSectionLoaded("telegram");}}>
      <summary><span><b>Telegram-уведомления</b><small>Подключение webhook бота</small></span><span className="admin-section-count"><Bell size={16}/></span></summary>
      <div className="help-block admin-editor">
        <p className="hint">Состояние webhook проверяется напрямую через Telegram. Покупатели отдельно запускают бота командой /start.</p>
        {botWebhookStatus==="checking"&&<p className="admin-message" role="status">Проверяем подключение webhook…</p>}
        {botWebhookStatus==="connected"&&<p className="admin-message" role="status">✓ Webhook подключён и зарегистрирован в Telegram.</p>}
        {botWebhookStatus==="disconnected"&&<p className="admin-message" role="status">Webhook не подключён. Для доставки уведомлений подключите бота.</p>}
        {botWebhookStatus==="error"&&<p className="admin-message admin-error" role="alert">{botSetupMessage||"Не удалось проверить состояние webhook."}</p>}
        {botSetupMessage&&botWebhookStatus!=="error"&&<p className="hint" role="status">{botSetupMessage}</p>}
        <button className="button button-primary" disabled={botSetupBusy||botWebhookStatus==="checking"} onClick={()=>void setupTelegramBot()}>{botSetupBusy?"Подключаем…":botWebhookStatus==="connected"?"Переподключить webhook":"Подключить Telegram-бота"}</button>
        <button className="button button-outline small" disabled={botSetupBusy||botWebhookStatus==="checking"} onClick={()=>void checkTelegramWebhook()}>Проверить ещё раз</button>
      </div>
    </details>
    <details open={activeAdminSection==="broadcast"} style={{display:activeAdminSection==="broadcast"?"":"none"}} className="admin-section" onToggle={e=>{if(e.currentTarget.open)ensureSectionLoaded("broadcast");}}>
      <summary><span><b>Рассылка</b><small>Массовые и личные сообщения покупателям</small></span><span className="admin-section-count"><Send size={16}/></span></summary>
      <div className="help-block admin-editor">
        <div className="broadcast-subnav" role="tablist" aria-label="Разделы рассылки">
          <button type="button" className={broadcastView==="mass"?"active":""} onClick={()=>setBroadcastView("mass")}>Массовая рассылка</button>
          <button type="button" className={broadcastView==="direct"?"active":""} onClick={()=>setBroadcastView("direct")}>Личные сообщения</button>
          <button type="button" className={broadcastView==="archive"?"active":""} onClick={()=>{setBroadcastView("archive");void loadBroadcastHistory();}}>Архив рассылок</button>
        </div>
        {broadcastView==="direct"&&<>
          <h3>Личное сообщение покупателю</h3>
          <label className="admin-field">Найти покупателя
            <input className="admin-input" value={broadcastCustomerSearch} onChange={e=>setBroadcastCustomerSearch(e.target.value)} placeholder="Имя, Telegram или номер покупателя"/>
          </label>
          <label className="admin-field">Получатель
            <AdminSelect value={broadcastCustomerId} onChange={setBroadcastCustomerId} placeholder="Выберите покупателя" searchable options={customers.filter(customer=>!!customer.telegram_chat_id&&[customer.display_name??"",customer.telegram_username??"",String(customer.telegram_id??""),publicId("USR",customer.public_number??0)].some(value=>String(value).toLocaleLowerCase("ru-RU").includes(broadcastCustomerSearch.trim().replace(/^@/,"").toLocaleLowerCase("ru-RU")))).map(customer=>({value:customer.id,label:(customer.display_name||"Без имени")+" · "+(customer.telegram_username?"@"+customer.telegram_username:publicId("USR",customer.public_number??0))}))}/> 
          </label>
          <div className="admin-field">
            <label htmlFor="broadcast-message">Текст сообщения</label>
            <div className="broadcast-format-toolbar">
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("b")}><b>Ж</b></button>
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("i")}><i>К</i></button>
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("u")}><u>Ч</u></button>
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("s")}>Зач</button>
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("code")}>Код</button>
              <button type="button" className="button button-outline small" onClick={addBroadcastLink}>Ссылка</button>
            </div>
            <textarea id="broadcast-message" ref={broadcastEditorRef} className="admin-input broadcast-rich-editor" rows={7} value={broadcastMessage} onChange={e=>setBroadcastMessage(e.target.value)} placeholder="Введите текст сообщения. Переносы строк сохраняются." />
            <p className="hint">{telegramHtmlToText(broadcastMessage).length}/{broadcastImage?1024:4096} символов{broadcastImage?" (подпись к фото)":""}</p>
          </div>
          <div className="broadcast-image-tools">
            <input ref={broadcastImageInputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e=>chooseBroadcastImage(e.target.files?.[0]??null)}/>
            <button type="button" className="button button-outline small" onClick={()=>broadcastImageInputRef.current?.click()}>Добавить фото</button>
            {broadcastImage&&<button type="button" className="button button-outline small" onClick={()=>chooseBroadcastImage(null)}>Убрать фото</button>}
            {broadcastImagePreview&&<img className="broadcast-image-preview" src={broadcastImagePreview} alt="Предпросмотр изображения"/>}
          </div>
          <button className="button button-primary" disabled={broadcastDirectBusy||!broadcastCustomerId||(!telegramHtmlToText(broadcastMessage).trim()&&!broadcastImage)||telegramHtmlToText(broadcastMessage).length>(broadcastImage?1024:4096)} onClick={()=>{if(window.confirm("Отправить личное сообщение выбранному покупателю?"))void sendBroadcastDirect();}}>{broadcastDirectBusy?"Отправляем…":"Отправить сообщение"}</button>
          {broadcastError&&<p className="admin-message admin-error" role="alert">{broadcastError}</p>}
          {broadcastResult&&<p className="admin-message" role="status">{broadcastResult}</p>}
        </>}
        {broadcastView==="mass"&&<>
          <h3>Сообщение всем покупателям</h3>
          <div className="admin-field">
            <label htmlFor="broadcast-message">Текст сообщения</label>
            <div className="broadcast-format-toolbar">
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("b")}><b>Ж</b></button>
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("i")}><i>К</i></button>
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("u")}><u>Ч</u></button>
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("s")}>Зач</button>
              <button type="button" className="button button-outline small" onClick={()=>applyBroadcastFormat("code")}>Код</button>
              <button type="button" className="button button-outline small" onClick={addBroadcastLink}>Ссылка</button>
            </div>
            <textarea id="broadcast-message" ref={broadcastEditorRef} className="admin-input broadcast-rich-editor" rows={7} value={broadcastMessage} onChange={e=>setBroadcastMessage(e.target.value)} placeholder="Введите текст сообщения. Переносы строк сохраняются." />
            <p className="hint">{telegramHtmlToText(broadcastMessage).length}/{broadcastImage?1024:4096} символов{broadcastImage?" (подпись к фото)":""}</p>
          </div>
          <div className="broadcast-image-tools">
            <input ref={broadcastImageInputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e=>chooseBroadcastImage(e.target.files?.[0]??null)}/>
            <button type="button" className="button button-outline small" onClick={()=>broadcastImageInputRef.current?.click()}>Добавить фото</button>
            {broadcastImage&&<button type="button" className="button button-outline small" onClick={()=>chooseBroadcastImage(null)}>Убрать фото</button>}
            {broadcastImagePreview&&<img className="broadcast-image-preview" src={broadcastImagePreview} alt="Предпросмотр изображения"/>}
          </div>
          <div className="admin-actions">
            <button className="button button-outline" disabled={broadcastBusy!==""} onClick={()=>void refreshBroadcastRecipients()}>{broadcastBusy==="preview"?"Считаем…":"Посчитать получателей"}</button>
            <button className="button button-outline" disabled={broadcastBusy!==""||(!telegramHtmlToText(broadcastMessage).trim()&&!broadcastImage)} onClick={()=>void sendBroadcastTest()}>{broadcastBusy==="test"?"Отправляем…":"Тест себе"}</button>
            <button className="button button-primary" disabled={broadcastBusy!==""||(!telegramHtmlToText(broadcastMessage).trim()&&!broadcastImage)||telegramHtmlToText(broadcastMessage).length>(broadcastImage?1024:4096)} onClick={()=>void sendBroadcast()}>{broadcastBusy==="send"?"Отправляем…":"Начать рассылку"}</button>
          </div>
          {broadcastRecipients!==null&&<p className="hint">Получателей с подключённым ботом: {broadcastRecipients}</p>}
          {broadcastError&&<p className="admin-message admin-error" role="alert">{broadcastError}</p>}
          {broadcastResult&&<p className="admin-message" role="status">{broadcastResult}</p>}
        </>}
        {broadcastView==="archive"&&<>
          <div className="admin-orders-heading"><div><h2>Архив рассылок</h2><p className="hint">История массовых кампаний и личных сообщений.</p></div><button className="button button-outline small" disabled={broadcastHistoryLoading} onClick={()=>void loadBroadcastHistory()}>{broadcastHistoryLoading?"Загружаем…":"Обновить"}</button></div>
          {broadcastHistoryLoading&&<p className="hint">Загружаем архив…</p>}
          <h3>Массовые рассылки</h3>
          {broadcastHistory.length===0&&!broadcastHistoryLoading&&<p className="hint">Массовых рассылок пока нет.</p>}
          <div className="admin-order-list">{broadcastHistory.map((campaign:any)=><article className="admin-order" key={campaign.id}>
            <div className="admin-order-top"><b>{telegramHtmlToText(broadcastCampaignContent(campaign.message).text).slice(0,72)||"Фото без подписи"}</b><span>{campaign.status==="sending"?"В процессе":campaign.status==="completed"?"Завершена":campaign.status==="completed_with_errors"?"Завершена с ошибками":"Требует продолжения"}</span></div>
            <p className="hint">{new Date(campaign.created_at).toLocaleString("ru-RU")} · Отправлено: {campaign.sent_count}/{campaign.total_recipients} · Ошибок: {campaign.failed_count}{broadcastCampaignContent(campaign.message).imagePath?" · Фото":""}</p>
            {(campaign.status==="sending"||campaign.status==="failed")&&<button className="button button-outline small" disabled={broadcastBusy!==""} onClick={()=>void resumeBroadcast(campaign.id)}>{broadcastBusy==="send"?"Обрабатываем…":"Продолжить рассылку"}</button>}
          </article>)}</div>
          <div className="admin-divider"/>
          <h3>Личные сообщения</h3>
          {broadcastDirectHistory.length===0&&!broadcastHistoryLoading&&<p className="hint">Личных сообщений пока нет.</p>}
          <div className="admin-order-list">{broadcastDirectHistory.map((item:any)=><article className="admin-order" key={item.id}>
            <div className="admin-order-top"><b>{item.recipient?.display_name||"Покупатель"}{item.recipient?.telegram_username?" · @"+item.recipient.telegram_username:""}</b><span>{item.status==="sent"?"Отправлено":item.status==="sending"?"В процессе":"Ошибка отправки"}</span></div>
            <p>{telegramHtmlToText(broadcastCampaignContent(item.message).text).slice(0,180)||"Фото без подписи"}</p>
            <p className="hint">{new Date(item.created_at).toLocaleString("ru-RU")}{item.image_attached?" · Фото":""}{item.sent_at?" · Отправлено в Telegram":""}</p>
            {item.error&&<p className="hint">Причина: {item.error}</p>}
          </article>)}</div>
        </>}
      </div>
    </details>
    <details open={activeAdminSection==="public_names"} style={{display:activeAdminSection==="public_names"?"":"none"}} className="admin-section" onToggle={e=>{if(e.currentTarget.open)ensureSectionLoaded("public_names");}}>
      <summary><span><b>Модерация публичных имён</b><small>Запросы покупателей для розыгрышей копилки</small></span><span className="admin-section-count">{publicNameRequests.length}</span></summary>
      <div className="help-block admin-editor">
        <div className="admin-orders-heading"><div><h2>Имена на проверке</h2><p className="hint">Одобрение нового имени заменяет прежнее. При отказе причина отправляется покупателю.</p></div><button className="button button-outline small" onClick={()=>void loadPublicNameRequests()} disabled={publicNameRequestsLoading}>{publicNameRequestsLoading?"Загружаем…":"Обновить"}</button></div>
        {publicNameReviewMessage&&<p className="admin-message" role="status">{publicNameReviewMessage}</p>}
        {publicNameRequestsLoading?<p className="hint">Загружаем запросы…</p>:publicNameRequests.length===0?<div className="empty-panel"><Users/><b>Нет запросов на проверку</b><span>Новые публичные имена появятся здесь.</span></div>:
          <div className="admin-order-list">{publicNameRequests.map(request=><article className="admin-order" key={request.id}>
            <div className="admin-order-top"><b>{request.requested_name}</b><span>Ожидает проверки</span></div>
            <p>{request.display_name||"Покупатель"}{request.telegram_username?" · @"+request.telegram_username:""}</p>
            <p className="hint">Telegram ID: {request.telegram_id??"не указан"} · Дата: {new Date(request.created_at).toLocaleString("ru-RU")}</p>
            {request.approved_name&&<p className="hint">Сейчас действует: <b>{request.approved_name}</b></p>}
            <div className="admin-order-actions"><button className="button button-primary small" disabled={publicNameReviewBusy===request.id} onClick={()=>void reviewPublicName(request,true)}>{publicNameReviewBusy===request.id?"Сохраняем…":"Одобрить"}</button><button className="button button-outline small" disabled={publicNameReviewBusy===request.id} onClick={()=>void reviewPublicName(request,false)}>Отклонить</button></div>
          </article>)}</div>}
      </div>
    </details>
    <details open={activeAdminSection==="customers"} style={{display:activeAdminSection==="customers"?"":"none"}} className="admin-section" onToggle={e=>{if(e.currentTarget.open)ensureSectionLoaded("customers");}}>
      <summary><span><b>Покупатели</b><small>Пользователи, вошедшие через Telegram</small></span><span className="admin-section-count">{customers.length}</span></summary>
      <div className="help-block admin-editor">
        <div className="admin-orders-heading"><div><h2>Покупатели</h2><p className="hint">Профили создаются автоматически при первом успешном входе через Telegram.</p></div><button className="button button-outline small" onClick={()=>void loadCustomers()} disabled={customersLoading}>Обновить</button></div>
        <label className="admin-field">Поиск по имени, @username, Telegram ID или номеру клиента<input className="admin-input" value={customerSearch} onChange={e=>setCustomerSearch(e.target.value)} placeholder="Имя, @username или Telegram ID"/></label>
        {customersError&&<div className="admin-message admin-error" role="alert">{customersError}<button className="button button-outline small" onClick={()=>void loadCustomers()} disabled={customersLoading}>Повторить загрузку</button></div>}
        {customersLoading?<p className="hint">Загружаем покупателей…</p>:!customersError&&customers.length===0?<div className="empty-panel"><Users/><b>Покупателей пока нет</b><span>Они появятся после первого входа через Telegram.</span></div>:!customersError&&filteredCustomers.length===0?<p className="hint">Ничего не найдено.</p>:<div className="admin-order-list">{filteredCustomers.map(customer=><article className="admin-order" key={customer.id}><div className="admin-order-top"><b>{customer.display_name||"Пользователь Telegram"}</b><span>{publicId("USR",customer.public_number??0)}</span></div><p className="hint">{customer.telegram_username?`@${customer.telegram_username} · `:""}Telegram ID: {customer.telegram_id} · Бот: {customer.telegram_linked_at?"подключён":"не подключён"} · Регистрация: {new Date(customer.created_at).toLocaleDateString("ru-RU")}</p><button className="button button-outline small" onClick={()=>{setPromoType("personal");setPromoTelegramId(String(customer.telegram_id));}}>Выбрать для персонального промокода</button></article>)}</div>}
      </div>
    </details>
    <details open={activeAdminSection==="suppliers"} style={{display:activeAdminSection==="suppliers"?"":"none"}} className="admin-section" onToggle={e=>{if(e.currentTarget.open)setSupplierSectionOpen(true);}}><summary><span><b>Поставщики</b><small>Цены, описание и остатки</small></span><span className="admin-section-count">{suppliers.length}</span></summary>
    <div className="help-block admin-editor">
      <h2>Редактирование поставщика</h2>
      <label className="admin-field">Поставщик<AdminSelect value={selected?.id??""} onChange={setSupplierId} options={suppliers.map(s=>({value:s.id,label:s.name}))} placeholder="Выберите поставщика"/></label>
      <label className="admin-field">Название<input className="admin-input" value={name} onChange={e=>setName(e.target.value)} maxLength={80}/></label>
      <label className="admin-field">Описание<input className="admin-input" value={description} onChange={e=>setDescription(e.target.value)} maxLength={120}/></label>
      <label className="admin-field">День обновления ассортимента каждый месяц<input className="admin-input" type="number" min="1" max="31" step="1" value={restockDay} onChange={e=>setRestockDay(e.target.value)} placeholder="1–31"/><small className="hint">День можно менять здесь. Следующая дата обновления рассчитывается автоматически каждый месяц.</small></label>
      <div className="admin-stock-grid"><label className="admin-field">Общий остаток, ГБ<input className="admin-input" type="number" min={reservedGb} step="1" value={totalGb} onChange={e=>setTotalGb(Number(e.target.value))}/></label><div className="admin-reserved"><span>Зарезервировано</span><b>{loading?"…":reservedGb+" ГБ"}</b></div></div>
      <p className="hint">Общий остаток включает зарезервированные гигабайты. Нельзя установить значение ниже {reservedGb} ГБ. Доступный остаток рассчитывается автоматически.</p>
      <h2>Цены пакетов</h2>
      <div className="admin-price-grid">{packages.map(p=><label className="admin-price" key={p.id}><span>{p.gb} ГБ</span><input className="admin-input" type="number" min="0" step="0.01" value={prices[p.gb] ?? ""} onChange={e=>setPrices(old=>({...old,[p.gb]:e.target.value}))} aria-label={"Цена за "+p.gb+" ГБ"}/><small>₽</small></label>)}</div>
      {message&&<p className="admin-message" role="status">{message}</p>}
      <button className="button button-primary full" disabled={saving||loading||!selected} onClick={()=>void save()}>{saving?"Сохраняем…":"Сохранить изменения"}</button>
    </div>
     </details>
   <details open={activeAdminSection==="promos"} style={{display:activeAdminSection==="promos"?"":"none"}} className="admin-section" onToggle={e=>{if(e.currentTarget.open)ensureSectionLoaded("promos");}}><summary><span><b>Промокоды</b><small>Создание, назначение и отключение скидок</small></span></summary>
    <div className="help-block admin-editor">
      <div className="admin-orders-heading"><div><h2>Промокоды</h2><p className="hint">Создание кодов со скидкой, сроком действия и общим лимитом применений.</p></div><button className="button button-outline small" onClick={()=>void loadPromos()} disabled={promoLoading}>Обновить</button></div>
      <div className="admin-form-grid">
        <label className="admin-field">Код<input className="admin-input" value={promoCodeInput} onChange={e=>setPromoCodeInput(e.target.value.toUpperCase())} maxLength={40} placeholder="T2WELCOME"/></label>
        <label className="admin-field">Скидка, %<input className="admin-input" type="number" min="0.01" max="100" step="0.01" value={promoDiscount} onChange={e=>setPromoDiscount(e.target.value)}/></label>
        <label className="admin-field">Тип промокода<AdminSelect value={promoType} onChange={value=>setPromoType(value as "public"|"private"|"personal")} options={[{value:"public",label:"Публичный — раздел «Акции»"},{value:"private",label:"Приватный общий — только по передаче кода"},{value:"personal",label:"Персональный — конкретный Telegram ID"}]}/></label>
        {promoType==="personal"&&<label className="admin-field">Покупатель<AdminSelect value={promoTelegramId} onChange={setPromoTelegramId} placeholder="Выберите покупателя" searchable options={customers.map(customer=>({value:String(customer.telegram_id),label:(customer.display_name||"Без имени")+" · "+publicId("USR",customer.public_number??0)+" · TG "+customer.telegram_id}))}/><small className="hint">Покупатели появляются автоматически после первого входа через Telegram.</small></label>}
        <label className="admin-field">Лимит применений<input className="admin-input" type="number" min="1" step="1" value={promoMaxUses} onChange={e=>setPromoMaxUses(e.target.value)} placeholder="Без лимита"/></label>
        <label className="admin-field">Начало действия<input className="admin-input" type="datetime-local" value={promoStarts} onChange={e=>setPromoStarts(e.target.value)}/></label>
        <label className="admin-field">Окончание действия<input className="admin-input" type="datetime-local" value={promoEnds} onChange={e=>setPromoEnds(e.target.value)}/></label>
      </div>
      {promoError&&<div className="admin-message admin-error" role="alert">{promoError}<button className="button button-outline small" onClick={()=>void loadPromos()} disabled={promoLoading}>Повторить загрузку</button></div>}
      <button className="button button-primary full" disabled={promoSaving||!promoCodeInput.trim()} onClick={()=>void savePromo()}>{promoSaving?"Сохраняем…":"Создать промокод"}</button>
      {promoLoading?<p className="hint">Загружаем промокоды…</p>:activePromos.length===0?<div className="empty-panel"><Ticket/><b>Активных промокодов пока нет</b><span>Новые промокоды появятся здесь после создания.</span></div>:<div className="admin-order-list">{activePromos.map(promo=><article className="admin-order" key={promo.id}>
        <div className="admin-order-top"><b>{promo.code} · {Number(promo.discount_percent)}%</b><span>Активен</span></div>
        <p className="hint">{promo.promo_type==="public"?"Публичный":promo.promo_type==="personal"?"Персональный · Telegram ID "+promo.assigned_telegram_id:"Приватный общий"}</p>
        <p className="hint">Использовано: {promo.uses_count}{promo.max_uses===null?" / без лимита":` / ${promo.max_uses}`} · {promo.starts_at?`с ${new Date(promo.starts_at).toLocaleString("ru-RU")}`:"без даты начала"} · {promo.ends_at?`до ${new Date(promo.ends_at).toLocaleString("ru-RU")}`:"без срока окончания"}</p>
        <button className="button button-outline small" onClick={()=>void togglePromo(promo)} disabled={!!promoTogglingId}>{promoTogglingId===promo.id?"Сохраняем…":"Отключить"}</button>
      </article>)}</div>}
    </div>
     </details>
   <details open={activeAdminSection==="orders"} style={{display:activeAdminSection==="orders"?"":"none"}} className="admin-section" onToggle={e=>{if(e.currentTarget.open)ensureSectionLoaded("orders");}}><summary><span><b>Заказы</b><small>Поиск и ручное изменение статусов</small></span></summary>
    <div className="help-block admin-editor">
      <div className="admin-orders-heading"><div><h2>Заказы</h2><p className="hint">История загружается блоками по 100 записей. Экспорт учитывает текущие поиск и фильтр.</p></div><div className="admin-actions-row"><button className="button button-outline small" onClick={()=>void exportOrdersXlsx()} disabled={ordersLoading||ordersExportBusy}>{ordersExportBusy?"Готовим файл…":"Скачать Excel (.xlsx)"}</button><button className="button button-outline small" onClick={()=>void loadOrders()} disabled={ordersLoading}>Обновить</button></div></div>
      {ordersError&&<div className="admin-message admin-error" role="alert">{ordersError}<button className="button button-outline small" onClick={()=>void loadOrders()} disabled={ordersLoading}>Повторить загрузку</button></div>}
      {ordersExportMessage&&<p className="hint" role="status">{ordersExportMessage}</p>}
      {!ordersLoading&&orders.length>0&&<div className="segmented-tabs admin-order-tabs" role="group" aria-label="Фильтр заказов"><button type="button" className={orderView==="active"?"active":""} aria-pressed={orderView==="active"} onClick={()=>setOrderView("active")}>В работе · {activeOrdersCount}</button><button type="button" className={orderView==="archive"?"active":""} aria-pressed={orderView==="archive"} onClick={()=>setOrderView("archive")}>Архив · {archivedOrdersCount}</button></div>}
      {!ordersLoading&&orders.length>0&&<div className="admin-order-filters">
        <label className="admin-field">Поиск<input className="admin-input" value={orderSearch} onChange={e=>setOrderSearch(e.target.value)} placeholder="ID заказа, ID клиента, поставщик…"/></label>
        <label className="admin-field">Статус<AdminSelect value={orderStatusFilter} onChange={setOrderStatusFilter} options={[{value:"all",label:"Все статусы"},...Object.entries(statusLabels).map(([value,label])=>({value,label}))]}/></label>
        <p className="hint">{orderView==="active"?"Заказы, требующие действий владельца.":"Завершённые, отменённые, истёкшие и возвращённые заказы."} Показано: {filteredOrders.length} из {orders.length} загруженных.</p>
      </div>}
      {ordersLoading?<p className="hint">Загружаем заказы…</p>:!ordersError&&orders.length===0?<div className="empty-panel"><ShoppingBag/><b>Заказов пока нет</b><span>Здесь появятся реальные заказы клиентов.</span></div>:!ordersError&&filteredOrders.length===0?<div className="empty-panel"><ShoppingBag/><b>Ничего не найдено</b><span>Измените поисковый запрос или фильтр статуса.</span></div>:
        <div className="admin-order-list">{filteredOrders.map(order=>{
          const next=allowedNext[order.status]??[];
          const supplier=suppliers.find(s=>s.id===order.supplier_id);
          const pack=packages.find(p=>p.id===order.package_id);
          const expanded=expandedOrder===order.id;
          return <article className="admin-order" key={order.id}>
            <div className="admin-order-top"><b>{supplier?.name??"Поставщик"} · {order.gigabytes} ГБ</b><span>{statusLabels[order.status]??order.status}</span></div>
            <div className="admin-order-meta"><span>{money(order.amount_kopecks/100)}</span><span>{new Date(order.created_at).toLocaleString("ru-RU")}</span></div>
            <p className="hint">Заказ: {publicId("ORD",order.public_number)} · Клиент: {publicId("USR",customerNumbers[order.customer_id]??0)} · Поставщик: {publicId("SUP",supplier?.publicNumber??0,4)} · Пакет: {publicId("PKG",pack?.publicNumber??0,4)}</p>
            <button type="button" className="button button-outline small admin-detail-toggle" aria-expanded={expanded} aria-controls={`admin-order-details-${order.id}`} onClick={()=>setExpandedOrder(expanded? "":order.id)}>{expanded?"Скрыть подробности":"Подробности заказа"}</button>
            {expanded&&<div id={`admin-order-details-${order.id}`} className="admin-order-details">
              <div><span>Номер заказа</span><b>{publicId("ORD",order.public_number)}</b></div>
              <div><span>Номер клиента</span><b>{publicId("USR",customerNumbers[order.customer_id]??0)}</b></div>
              <div><span>Номер поставщика</span><b>{publicId("SUP",supplier?.publicNumber??0,4)}</b></div>
              <div><span>Номер пакета</span><b>{publicId("PKG",pack?.publicNumber??0,4)}</b></div>
              <div><span>Создан</span><b>{new Date(order.created_at).toLocaleString("ru-RU")}</b></div>
              {["awaiting_payment","paid","transferring"].includes(order.status)&&<div className="admin-payment-entry">
                <label className="admin-field">Получено от покупателя, ₽
                  <input className="admin-input" type="text" inputMode="decimal"
                    value={receivedAmountInputs[order.id]??(order.received_amount_kopecks==null?"":(order.received_amount_kopecks/100).toFixed(2))}
                    onChange={e=>setReceivedAmountInputs(old=>({...old,[order.id]:e.target.value}))}
                    placeholder="Например, 180,00"/>
                </label>
                <div className="admin-payment-summary">
                  <span>Стоимость заказа: <b>{money(order.amount_kopecks/100)}</b></span>
                  <span>Переплата: <b>{money(Math.max(0,Math.round(Number((receivedAmountInputs[order.id]??(order.received_amount_kopecks==null?"0":(order.received_amount_kopecks/100).toString())).replace(",", "."))*100)-Number(order.amount_kopecks??0))/100)}</b></span>
                </div>
                <button className="button button-primary small" disabled={savingReceivedAmount===order.id||!String(receivedAmountInputs[order.id]??(order.received_amount_kopecks==null?"":order.received_amount_kopecks/100)).trim()}
                  onClick={()=>void saveReceivedAmount(order)}>
                  {savingReceivedAmount===order.id?"Сохраняем…":"Сохранить полученную сумму"}
                </button>
                {receivedAmountMessages[order.id]&&<p className="hint" role="status">{receivedAmountMessages[order.id]}</p>}
              </div>}
            </div>}
            {expanded&&order.status==="reserved"&&<div className="admin-order-actions">
              <button className="button button-outline small" disabled={retryingInitialOrderAlert===order.id} onClick={()=>void retryInitialOrderAlert(order)}>
                {retryingInitialOrderAlert===order.id?"Проверяем отправку…":"Проверить / повторить уведомления о создании"}
              </button>
              {initialOrderAlertMessages[order.id]&&<p className="hint" role="status">{initialOrderAlertMessages[order.id]}</p>}
            </div>}
            {expanded&&order.status!=="reserved"&&order.status!=="refunded"&&<div className="admin-order-actions">
              <button className="button button-outline small" disabled={retryingOrderNotification===order.id} onClick={()=>void retryOrderNotification(order)}>
                {retryingOrderNotification===order.id?"Проверяем отправку…":"Повторить уведомление Telegram"}
              </button>
              {orderNotificationMessages[order.id]&&<p className="hint" role="status" aria-live="polite">{orderNotificationMessages[order.id]}</p>}
            </div>}
            {next.length>0&&<div className="admin-order-actions">
              <AdminSelect value={orderTargets[order.id]??""} onChange={value=>setOrderTargets(old=>({...old,[order.id]:value}))} placeholder="Выберите новый статус" options={next.map(status=>({value:status,label:statusLabels[status]}))}/>
              <button className="button button-primary small" disabled={!orderTargets[order.id]||updatingOrder===order.id} onClick={()=>void updateOrder(order.id)}>{updatingOrder===order.id?"Сохраняем…":"Применить"}</button>
            </div>}
          </article>;
        })}</div>}
      {ordersHasMore&&<button className="button button-outline full" disabled={ordersLoadingMore||ordersLoading} onClick={()=>void loadMoreOrders()}>{ordersLoadingMore?"Загружаем…":`Загрузить ещё 100 заказов (${orders.length} загружено)`}</button>}
      {!ordersHasMore&&orders.length>0&&<p className="hint">Показана вся история заказов: {orders.length} записей.</p>}
    </div>
     </details>
    <PartnerOffersAdmin active={activeAdminSection==="partner_offers"}/>
    <PartnerOrdersAdmin active={activeAdminSection==="partner_orders"}/>
   <details open={activeAdminSection==="reviews"} style={{display:activeAdminSection==="reviews"?"":"none"}} className="admin-section" onToggle={e=>{if(e.currentTarget.open){ensureSectionLoaded("reviews");setReviewsSectionOpen(true);}else setReviewsSectionOpen(false);}}><summary><span><b>Отзывы</b><small>Публикация и скрытие отзывов</small></span><span className="admin-section-count">{adminReviews.filter(review=>!review.is_published).length>0?`На модерации: ${adminReviews.filter(review=>!review.is_published).length}`:"Все проверены"}</span></summary>
    <div className="help-block admin-editor">
      <div className="admin-orders-heading"><div><h2>Модерация отзывов</h2><p className="hint">Новые отзывы ждут ручного одобрения. Отклонённые отзывы удаляются безвозвратно.</p></div><button className="button button-outline small" onClick={()=>void loadReviews()} disabled={reviewsLoading}>Обновить</button></div>
      {reviewsError&&<div className="admin-message admin-error" role="alert">{reviewsError}<button className="button button-outline small" onClick={()=>void loadReviews()} disabled={reviewsLoading}>Повторить загрузку</button></div>}
      {Object.keys(rejectionRetryEvents).length>0&&<div className="admin-message admin-error" role="status"><b>Повторная отправка уведомлений об отклонении</b>{Object.keys(rejectionRetryEvents).map(eventId=><div key={eventId}><span className="hint">{rejectionRetryMessages[eventId]||"Уведомление ожидает повторной отправки."}</span><button className="button button-outline small" onClick={()=>void retryReviewRejectionAlert(eventId)} disabled={!!retryingRejectionEventId}>{retryingRejectionEventId===eventId?"Отправляем…":"Повторить уведомление покупателю"}</button></div>)}</div>}
      {reviewsLoading?<p className="hint">Загружаем отзывы…</p>:!reviewsError&&adminReviews.length===0?<p className="hint">Новых отзывов пока нет.</p>:!reviewsError&&<div className="admin-order-list">{adminReviews.map(review=>{
        const supplier=suppliers.find(item=>item.id===review.supplier_id);
        return <article className="admin-order" key={review.id}>
          <div className="admin-order-top"><b>{review.is_anonymous?"Анонимный покупатель":review.author_name||"Без имени"} · {supplier?.name??"Поставщик"}</b><span>{review.is_published?"Опубликован":"На модерации"}</span></div>
          <p>{review.gigabytes?`${review.gigabytes} ГБ · `:""}{"★".repeat(review.rating)}{"☆".repeat(5-review.rating)}</p><p>{review.body}</p>
          <p className="hint">{new Date(review.created_at).toLocaleString("ru-RU")}</p>
          <button className="button button-primary small" onClick={()=>void setReviewPublished(review.id,true)} disabled={review.is_published||!!reviewActionId}>{reviewActionId===review.id?"Сохраняем…":"Одобрить и опубликовать"}</button>
          {!review.is_published&&<button className="button button-outline small" onClick={()=>void rejectReview(review.id)} disabled={!!reviewActionId}>{reviewActionId===review.id?"Отклоняем…":"Отклонить и удалить"}</button>}
          {!review.is_published&&<button className="button button-outline small" onClick={()=>void retryOwnerReviewAlert(review.id)} disabled={!!retryingReviewAlertId}>{retryingReviewAlertId===review.id?"Отправляем…":"Повторить уведомление владельцу"}</button>}
          {reviewAlertMessages[review.id]&&<p className="hint" role="status">{reviewAlertMessages[review.id]}</p>}
        </article>;
      })}</div>}
      <div className="admin-orders-heading"><div><h3>Исторические отзывы</h3><p className="hint">Старые отзывы сохраняются без изменений. Если выяснится продавец, выберите его; иначе оставьте «Не указан».</p></div><button className="button button-outline small" onClick={()=>void loadHistoricalReviews()} disabled={historicalReviewsLoading}>Обновить</button></div>
      {historicalReviewsError&&<div className="admin-message admin-error" role="alert">{historicalReviewsError}<button className="button button-outline small" onClick={()=>void loadHistoricalReviews()} disabled={historicalReviewsLoading}>Повторить загрузку</button></div>}
      {historicalReviewsLoading?<p className="hint">Загружаем исторические отзывы…</p>:!historicalReviewsError&&historicalAdminReviews.length===0?<p className="hint">Исторические отзывы не загружены.</p>:!historicalReviewsError&&<div className="admin-order-list">{historicalAdminReviews.map(review=><article className="admin-order" key={review.id}>
        <div className="admin-order-top"><b>{review.author} · {review.package_label}</b><span>{review.supplier_id?suppliers.find(item=>item.id===review.supplier_id)?.name??"Продавец": "Общий отзыв"}</span></div>
        <p>{review.body}</p><p className="hint">{review.review_date}</p>
        <label className="admin-field">Продавец<AdminSelect value={review.supplier_id??""} onChange={value=>void setHistoricalReviewSupplier(review.id,value)} options={[{value:"",label:"Не указан — общий отзыв"},...suppliers.map(supplier=>({value:supplier.id,label:supplier.name}))]}/></label>
      </article>)}</div>}
    </div>
    </details>
  </>;
}
function OrdersPage({suppliers,authenticated}:{suppliers:Supplier[];authenticated:boolean}) {
  const [orders,setOrders] = useState<any[]>([]);
  const [partnerOrders,setPartnerOrders] = useState<any[]>([]);
  const [orderRefunds,setOrderRefunds] = useState<Record<string,any>>({});
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [refreshKey,setRefreshKey] = useState(0);
  const [reviewRatings,setReviewRatings] = useState<Record<string,number>>({});
  const [reviewBodies,setReviewBodies] = useState<Record<string,string>>({});
  const [reviewAuthors,setReviewAuthors] = useState<Record<string,string>>({});
  const [reviewAnonymous,setReviewAnonymous] = useState<Record<string,boolean>>({});
  const [reviewOpen,setReviewOpen] = useState<Record<string,boolean>>({});
  const [reviewOutcomes,setReviewOutcomes] = useState<Record<string,string>>({});
  const [savingReview,setSavingReview] = useState("");
  const [reviewMessage,setReviewMessage] = useState<Record<string,string>>({});
  useEffect(()=>{
    let active=true;
    async function load(){
      setLoading(true);setError("");
      try {
        if(!supabase)throw new Error("Нет подключения к базе данных.");
        if(!authenticated){if(active){setOrders([]);setPartnerOrders([]);setOrderRefunds({});}return;}
        const {data:userData,error:userError}=await supabase.auth.getUser();
        if(userError||!userData.user)throw userError||new Error("Не удалось определить ваш аккаунт Telegram.");
        const [ordersResult,partnerResult,refundResult]=await Promise.all([
          supabase.from("orders")
            .select("id,public_number,supplier_id,gigabytes,amount_kopecks,status,created_at,reviews:reviews!reviews_order_customer_supplier_fkey(id)")
            .eq("customer_id",userData.user.id).order("created_at",{ascending:false}).limit(100),
          supabase.from("partner_orders")
            .select("id,public_number,partner_name,offer_title,amount_kopecks,received_amount_kopecks,valid_until,status,created_at")
            .eq("customer_id",userData.user.id).order("created_at",{ascending:false}).limit(100),
          supabase.from("order_refunds")
            .select("id,order_id,amount_kopecks,overpayment_kopecks,status,refund_confirmation,created_at,completed_at")
            .eq("customer_id",userData.user.id).order("created_at",{ascending:false}).limit(100)
        ]);
        if(ordersResult.error)throw ordersResult.error;
        if(partnerResult.error)throw partnerResult.error;
        if(refundResult.error)throw refundResult.error;
        const partnerRows=partnerResult.data??[];
        const refundQuery=partnerRows.length?await supabase.from("partner_order_refunds")
          .select("order_id,amount_kopecks,status,refund_confirmation,completed_at")
          .in("order_id",partnerRows.map((item:any)=>item.id)):{data:[],error:null};
        if(refundQuery.error)throw refundQuery.error;
        const refundMap=Object.fromEntries((refundQuery.data??[]).map((item:any)=>[item.order_id,item]));
        if(active){
          const rows=ordersResult.data??[];
          setOrders(rows.map((order:any)=>({...order,reviewed:Array.isArray(order.reviews)&&order.reviews.length>0})));
          setPartnerOrders(partnerRows.map((order:any)=>({...order,refund:refundMap[order.id]??null})));
          setOrderRefunds(Object.fromEntries((refundResult.data??[]).map((refund:any)=>[refund.order_id,refund])));
        }
      } catch(error) {
        if(active){setError("Не удалось загрузить заказы: "+("внутренняя ошибка"));setOrders([]);setPartnerOrders([]);setOrderRefunds({});}
      } finally {if(active)setLoading(false);}
    }
    void load();
    return ()=>{active=false;};
  },[authenticated,refreshKey]);
  const labels:Record<string,string> = {
    reserved:"Резерв создан",awaiting_payment:"Ожидает оплаты",paid:"Оплачен",
    transferring:"Передаётся",completed:"Завершён",cancelled:"Отменён",
    expired:"Закрыт владельцем",refunded:"Возвращён"
  };
  const submitReview = async(order:any)=>{
    if(!supabase||savingReview)return;
    const rating=reviewRatings[order.id]??5;
    const body=(reviewBodies[order.id]??"").trim();
    if(!body){setReviewMessage(old=>({...old,[order.id]:"Напишите несколько слов о покупке."}));return;}
    const outcome=order.status==="completed"?"completed":(reviewOutcomes[order.id]??"");
    if(order.status!=="completed"&&!["not_agreed","not_contacted"].includes(outcome)){setReviewMessage(old=>({...old,[order.id]:"Выберите результат общения с продавцом."}));return;}
    const authorName=(reviewAuthors[order.id]??"").trim();
    const anonymous=reviewAnonymous[order.id]??false;
    if(!anonymous&&!authorName){setReviewMessage(old=>({...old,[order.id]:"Укажите имя или выберите анонимный отзыв."}));return;}
    setSavingReview(order.id);setReviewMessage(old=>({...old,[order.id]:""}));
    try {
      const {data:userData,error:userError}=await supabase.auth.getUser();
      if(userError||!userData.user)throw userError||new Error("Не удалось определить аккаунт. Повторите вход через Telegram.");
      // A previous attempt may have committed even if its network response was lost.
      const {data:existingReview,error:existingReviewError}=await supabase.from("reviews")
        .select("id").eq("order_id",order.id).eq("customer_id",userData.user.id).maybeSingle();
      if(existingReviewError)throw existingReviewError;
      if(existingReview?.id){
        setOrders(old=>old.map(item=>item.id===order.id?{...item,reviewed:true}:item));
        setReviewMessage(old=>({...old,[order.id]:"Отзыв уже сохранён и ожидает модерации. Повторно отправлять его не нужно."}));
        return;
      }
      const {error}=await supabase.from("reviews").insert({order_id:order.id,customer_id:userData.user.id,supplier_id:order.supplier_id,rating,body,deal_outcome:outcome,author_name:anonymous?null:authorName,is_anonymous:anonymous,is_published:false});
      if(error)throw error;
      setOrders(old=>old.map(item=>item.id===order.id?{...item,reviewed:true}:item));
      setReviewMessage(old=>({...old,[order.id]:"Спасибо! Отзыв отправлен на модерацию владельцу."}));
      try {
        const {data:reviewRows,error:reviewLookupError}=await supabase.from("reviews")
          .select("id").eq("order_id",order.id).eq("customer_id",userData.user.id).maybeSingle();
        if(!reviewLookupError&&reviewRows?.id){
          let ownerAlertResult=await supabase.functions.invoke("notify-owner-new-review",{body:{reviewId:reviewRows.id}});
          if(ownerAlertResult.error){
            await new Promise(resolve=>setTimeout(resolve,1200));
            ownerAlertResult=await supabase.functions.invoke("notify-owner-new-review",{body:{reviewId:reviewRows.id}});
          }
          if(ownerAlertResult.error)console.error("Owner new-review Telegram alert failed.");
        }
      } catch(alertError) { console.error("Owner new-review alert could not be confirmed."); }
    } catch(error) {
      const message="внутренняя ошибка";
      const uncertain=error instanceof TypeError||/failed to fetch|network|fetch|timeout|timed out|connection|соединени|сеть/i.test(message);
      if(uncertain){
        setReviewMessage(old=>({...old,[order.id]:"Не удалось проверить, сохранился ли отзыв. Не отправляйте его повторно сразу: обновите «Мои заказы» и проверьте, появился ли статус «Вы уже оставили отзыв». Если нет — попробуйте снова."}));
      } else setReviewMessage(old=>({...old,[order.id]:"Не удалось отправить отзыв: "+message}));
    } finally {setSavingReview("");}
  };
  return <><SectionTitle eyebrow="ЛИЧНЫЙ КАБИНЕТ" title="Мои заказы" description="История заказов, текущие статусы и информация о резерве."/>
    <div className="help-block admin-editor">
      <div className="admin-orders-heading"><div><h2>История покупок</h2><p className="hint">Здесь отображаются только заказы вашего Telegram-аккаунта.</p></div><button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)} disabled={loading}>Обновить</button></div>
      {partnerOrders.length>0&&<><h3 className="section-heading">Промокоды от партнёров</h3><div className="admin-order-list">{partnerOrders.map(order=><article className="admin-order" key={order.id}>
        <div className="admin-order-top"><b>{publicId("PRM",order.public_number)}</b><span>{labels[order.status]??order.status}</span></div>
        <div className="admin-order-meta"><span>{order.partner_name} · {order.offer_title}</span><span>{money(order.amount_kopecks/100)}</span></div>
        {order.valid_until&&<p className="hint">Акция действует до {String(order.valid_until).split("-").reverse().join(".")}</p>}
        <p className="hint">Создан: {new Date(order.created_at).toLocaleString("ru-RU")}</p>
        {order.status==="reserved"&&<p className="hint">Заказ создан. Ожидайте подтверждения владельцем.</p>}
        {order.status==="awaiting_payment"&&<div className="admin-message">Владелец подтвердил заказ. Согласуйте оплату через Telegram; не переводите деньги до получения актуальных реквизитов.</div>}
        {order.status==="paid"&&<p className="hint">Оплата подтверждена. Владелец подготовит и отправит промокод вам в личные сообщения Telegram.</p>}
        {order.status==="transferring"&&<p className="hint">Владелец готовит отправку промокода.</p>}
        {order.status==="completed"&&<p className="hint">Промокод отправлен владельцем. Если сообщение не пришло, обратитесь в поддержку и укажите номер заказа.</p>}
        {order.status==="cancelled"&&<p className="hint">Заказ отменён. {order.refund?.status==="pending"?"Владелец должен вручную вернуть фактически полученную сумму.": "Обратитесь в поддержку, если нужна дополнительная информация."}</p>}
        {order.status==="refunded"&&<p className="hint">Возврат выполнен владельцем: {money(Number(order.refund?.amount_kopecks??0)/100)}. {order.refund?.refund_confirmation? "Подтверждение: "+order.refund.refund_confirmation:""}</p>}
        {order.status==="expired"&&<p className="hint">Заказ закрыт владельцем.</p>}
      </article>)}</div></>}
      {error&&<div className="admin-message admin-error" role="alert">{error}<button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)} disabled={loading}>Повторить загрузку</button></div>}
      {loading?<p className="hint">Загружаем ваши заказы…</p>:error&&orders.length===0?null:orders.length===0?<div className="empty-panel"><ShoppingBag/><b>Заказов пока нет</b><span>После оформления заказа он появится в этом разделе.</span></div>:
        <div className="admin-order-list">{orders.map(order=>{
          const supplier=suppliers.find(s=>s.id===order.supplier_id);
          const created=new Date(order.created_at);
          const reserveActive=["reserved","awaiting_payment","paid","transferring"].includes(order.status);
          return <article className="admin-order" key={order.id}>
            <div className="admin-order-top"><b>{publicId("ORD",order.public_number)}</b><span>{labels[order.status]??order.status}</span></div>
            <div className="admin-order-meta"><span>{supplier?.name??"Поставщик"} · {order.gigabytes} ГБ</span><span>{money(order.amount_kopecks/100)}</span></div>
            <p className="hint">Создан: {created.toLocaleString("ru-RU")}</p>
            {orderRefunds[order.id]&&<div className="admin-message">
              <b>Возврат оплаты</b>
              <p>Сумма к возврату: {money(orderRefunds[order.id].amount_kopecks/100)}{orderRefunds[order.id].overpayment_kopecks>0?" (включая переплату "+money(orderRefunds[order.id].overpayment_kopecks/100)+")":""}.</p>
              <p>{orderRefunds[order.id].status==="completed"?"Владелец подтвердил фактический перевод возврата.":"Возврат ожидает ручного выполнения владельцем."}</p>
              {orderRefunds[order.id].refund_confirmation&&<p className="hint">Подтверждение перевода: {orderRefunds[order.id].refund_confirmation}</p>}
              {orderRefunds[order.id].completed_at&&<p className="hint">Дата возврата: {new Date(orderRefunds[order.id].completed_at).toLocaleString("ru-RU")}</p>}
            </div>}
            {reserveActive&&<p className="hint">Резерв сохраняется до обработки заказа владельцем. Само по себе время не приводит к отмене заказа.</p>}
            {order.status==="awaiting_payment"&&<div className="admin-message">Владелец подтвердил заказ. Откройте раздел «Уведомления» или сообщение от @T2Gigabot: там указаны сумма, способы оплаты и номер для оплаты. После перевода отправьте в поддержку скриншот оплаты, название банка и номер телефона T2 для получения гигабайтов. Не оплачивайте по устаревшим сообщениям — сверьте номер и сумму с уведомлением по этому заказу. <a href="https://t.me/T2_Giga?direct" target="_blank" rel="noreferrer">Написать в поддержку</a>.</div>}
            {order.status==="reserved"&&<p className="hint">Заказ создан и зарезервирован. Дождитесь подтверждения владельцем — после него инструкции по оплате появятся в уведомлениях.</p>}
            {order.status==="paid"&&<p className="hint">Оплата отмечена владельцем. Ожидайте передачи гигабайтов.</p>}
            {order.status==="transferring"&&<p className="hint">Передача гигабайтов выполняется. Следите за обновлением статуса.</p>}
            {(order.status==="completed"||order.status==="cancelled"||order.status==="expired")&&<>{order.status==="completed"?<p className="hint">Заказ завершён. Спасибо за покупку!</p>:<p className="hint">Расскажите о взаимодействии с продавцом.</p>}{order.reviewed?<p className="admin-message">Вы уже оставили отзыв по этому заказу.</p>:<>{!reviewOpen[order.id]?<button className="button button-outline small" onClick={()=>setReviewOpen(old=>({...old,[order.id]:true}))}>Оставить отзыв</button>:<div className="review-form"><div className="admin-orders-heading"><h3>Отзыв по заказу {publicId("ORD",order.public_number)}</h3><button className="button button-outline small" onClick={()=>setReviewOpen(old=>({...old,[order.id]:false}))}>Свернуть</button></div><label className="admin-field">Ваше имя<input className="admin-input" maxLength={60} value={reviewAuthors[order.id]??""} disabled={reviewAnonymous[order.id]??false} onChange={e=>setReviewAuthors(old=>({...old,[order.id]:e.target.value}))} placeholder={reviewAnonymous[order.id]?"Имя скрыто для анонимного отзыва":"Как к вам обращаться"}/></label><label className="admin-field review-anonymous-option"><span>Оставить отзыв анонимно</span><input type="checkbox" checked={reviewAnonymous[order.id]??false} onChange={e=>setReviewAnonymous(old=>({...old,[order.id]:e.target.checked}))}/></label>{order.status!=="completed"?<label className="admin-field">Результат общения<select className="admin-input" value={reviewOutcomes[order.id]??""} onChange={e=>setReviewOutcomes(old=>({...old,[order.id]:e.target.value}))}><option value="">Выберите вариант</option><option value="not_contacted">Не удалось связаться с продавцом</option><option value="not_agreed">Связались, но не договорились</option></select></label>:null}<label className="admin-field">Оценка<select className="admin-input" value={reviewRatings[order.id]??5} onChange={e=>setReviewRatings(old=>({...old,[order.id]:Number(e.target.value)}))}><option value={5}>5 — Отлично</option><option value={4}>4 — Хорошо</option><option value={3}>3 — Нормально</option><option value={2}>2 — Плохо</option><option value={1}>1 — Очень плохо</option></select></label><p className="hint">Товар и поставщик привязаны к этому заказу. Имя не связано с профилем Telegram. После отправки отзыв попадёт владельцу на модерацию.</p><label className="admin-field">Ваш отзыв<textarea className="admin-input" rows={3} maxLength={2000} value={reviewBodies[order.id]??""} onChange={e=>setReviewBodies(old=>({...old,[order.id]:e.target.value}))} placeholder="Расскажите о покупке"/></label><button className="button button-primary small" disabled={savingReview===order.id} onClick={()=>void submitReview(order)}>{savingReview===order.id?"Отправляем…":"Отправить на модерацию"}</button>{reviewMessage[order.id]&&<p className="hint">{reviewMessage[order.id]}</p>}</div>}</>}</>}
            {(order.status==="cancelled"||order.status==="expired"||order.status==="refunded")&&<p className="hint">По этому заказу новые действия не требуются. Если нужна помощь, обратитесь к владельцу через Telegram.</p>}
          </article>;
        })}</div>}
    </div>
  </>;
}

function HelpPage() {
 const [opened, setOpened] = useState<string | null>(null);
 const groups = [
  { title: "Заказы", items: [
   ["Как оформить заказ?", "Откройте раздел «Магазин», выберите нужный объём гигабайтов и поставщика. Проверьте стоимость и наличие, при необходимости укажите промокод и нажмите кнопку оформления заказа."],
   ["Что происходит после создания заказа?", "После оформления заказ получает статус «Создан». Дождитесь, пока владелец проверит и подтвердит заказ. После подтверждения вы получите отдельное уведомление с дальнейшими инструкциями."],
   ["Где посмотреть мои заказы?", "Откройте свой профиль и перейдите в раздел «Мои заказы». Там можно посмотреть историю покупок и текущие статусы заказов."],
   ["Что означают статусы заказа?", <div className="faq-status-list"><p><b>Создан</b> — заказ оформлен и ожидает обработки.</p><p><b>Ожидает оплаты</b> — владелец подтвердил заказ. Нужно согласовать оплату и передачу гигабайтов.</p><p><b>Оплачен</b> — оплата подтверждена владельцем.</p><p><b>Передаётся</b> — выполняется передача гигабайтов.</p><p><b>Завершён</b> — заказ успешно выполнен.</p><p><b>Отменён</b> — заказ отменён владельцем.</p><p><b>Закрыт владельцем</b> — владелец вручную закрыл заказ, резерв освобождён.</p><p><b>Возвращён</b> — по заказу оформлен возврат.</p></div>]
  ]},
  { title: "Оплата и резерв", items: [
   ["Как происходит оплата?", "После подтверждения заказа откройте раздел «Уведомления» или сообщение от @T2Gigabot. Там указаны сумма, доступные способы оплаты и номер для оплаты. Переведите точную сумму по актуальным инструкциям именно вашего заказа."],
   ["Как долго действует резерв?", "После создания заказа выбранный объём резервируется до обработки заказа владельцем. Автоматической отмены по времени нет. Если заказ отменён владельцем, резерв освобождается."],
   ["Что делать, если заказ долго не подтверждают?", "Проверьте статус в разделе «Мои заказы». Если подтверждение задерживается, напишите в поддержку и укажите номер заказа."],
   ["Можно ли отменить заказ?", "Покупатель не может самостоятельно отменить заказ. Обратитесь в поддержку. Отмена выполняется только владельцем с указанием причины. Если владелец отменяет уже оплаченный заказ, оформляется полный ручной возврат фактически полученной суммы; статус «Возвращён» появится после подтверждения перевода."]
  ]},
  { title: "Передача гигабайтов", items: [
   ["Что отправить после оплаты?", "Напишите в поддержку T2 Giga и укажите номер заказа. Отправьте скриншот оплаты, название банка, из которого выполнили перевод, и номер телефона T2, на который нужно передать гигабайты. После проверки оплаты владелец вручную выполнит передачу."],
   ["На какой номер можно получить гигабайты?", "На номер T2, тариф которого поддерживает получение пакетов интернета."],
   ["Сколько действуют полученные гигабайты?", "7 дней с момента передачи."],
   ["Можно ли продлить гигабайты?", "Да. В личном кабинете можно продлить срок до 30 дней за дополнительную плату."],
   ["Почему я не могу получить ещё один пакет?", "Одновременно может действовать только один полученный пакет. Для получения следующего нужно отключить или истратить предыдущий."],
   ["Почему передача может не получиться?", "Причиной могут быть ограничения тарифа, неоплаченная абонентская плата или ограничения услуги со стороны T2."],
   ["Что делать, если оплата прошла, а гигабайты не поступили?", "Не создавайте повторный заказ. Напишите в поддержку, укажите номер заказа и опишите ситуацию."]
  ]},
  { title: "Промокоды, отзывы и поддержка", items: [
   ["Как использовать промокод?", "Введите промокод при оформлении заказа. Если он действителен и подходит под условия акции, скидка отобразится до создания заказа. Промокоды могут иметь ограничения по сроку действия, доступным пакетам и другим условиям."],
   ["Как оставить отзыв?", "После завершения заказа откройте его в разделе «Мои заказы», заполните форму отзыва и отправьте её на проверку. Отзыв появится публично после одобрения владельцем."],
   ["Как связаться с поддержкой?", "Нажмите кнопку «Написать в поддержку». Откроется Telegram-чат T2 Giga. Если вопрос связан с заказом, укажите его номер."]
  ]}
 ];
 return <><SectionTitle eyebrow="ЦЕНТР ПОДДЕРЖКИ" title="Помощь" description="Ответы на частые вопросы о заказах, оплате и передаче гигабайтов."/>
  {groups.map((group, groupIndex) => <section className="help-block faq-group" key={group.title}>
   <h2>{group.title}</h2>
   <div className="faq-list">{group.items.map(([question, answer], itemIndex) => {
    const key = groupIndex + "-" + itemIndex;
    const isOpen = opened === key;
    return <div className={"faq-item" + (isOpen ? " is-open" : "")} key={key}>
     <button className="faq-question" type="button" aria-expanded={isOpen} onClick={() => setOpened(isOpen ? null : key)}>
      <span>{question}</span><span className="faq-chevron" aria-hidden="true">{isOpen ? "−" : "+"}</span>
     </button>
     {isOpen && <div className="faq-answer">{typeof answer === "string" ? <p>{answer}</p> : answer}</div>}
    </div>;
   })}</div>
  </section>)}
  <div className="help-block faq-support"><h2>Остались вопросы?</h2><p>Напишите в поддержку T2 Giga — поможем разобраться.</p><a className="button button-outline" href="https://t.me/T2_Giga?direct" target="_blank" rel="noreferrer"><MessageCircle size={16}/> Написать в поддержку</a></div>
 </>;
}
function LegalPage({kind}:{kind:"privacy"|"terms"}) {
 const contact = <a href="https://t.me/T2_Giga?direct" target="_blank" rel="noreferrer">Написать в поддержку</a>;
 if(kind==="privacy") return <><SectionTitle eyebrow="ДОКУМЕНТЫ" title="Политика конфиденциальности" description="Как T2 Giga использует данные для работы магазина и сопровождения заказов."/><div className="help-block legal-document">
 <p><b>Редакция:</b> 26 декабря 2026 года.</p>
 <h2>1. Общие положения</h2><p>Настоящая политика описывает, какие персональные данные пользователей обрабатываются при использовании T2 Giga, для каких целей они используются и как пользователь может обратиться по вопросам обработки своих данных.</p><p>Оператором персональных данных является владелец проекта T2 Giga.</p>
 <h2>2. Какие данные обрабатываются</h2><p>В рамках работы приложения могут обрабатываться следующие данные:</p><ul><li>Данные Telegram: идентификатор пользователя, имя и username, если они доступны.</li><li>Данные профиля: сведения, необходимые для работы учётной записи.</li><li>Данные заказов: номер заказа, объём гигабайтов, поставщик, стоимость, промокод, статус и даты операций.</li><li>Данные отзывов: оценка, текст отзыва, сведения об авторстве и статус модерации.</li><li>Данные взаимодействия с приложением: сведения, необходимые для оформления и обработки заказов, уведомлений и обращений.</li><li>Технические данные: информация, необходимая для безопасности, диагностики ошибок и стабильной работы приложения.</li></ul>
 <h2>3. Цели обработки данных</h2><p>Данные используются для:</p><ul><li>авторизации пользователя и работы профиля;</li><li>оформления и обработки заказов;</li><li>учёта резервов и доступного объёма гигабайтов;</li><li>применения промокодов;</li><li>отправки уведомлений покупателям и владельцу проекта;</li><li>обработки и модерации отзывов;</li><li>ведения истории заказов;</li><li>предотвращения повторной обработки операций;</li><li>обеспечения безопасности и устранения технических ошибок;</li><li>ответов на обращения в поддержку.</li></ul>
 <h2>4. Telegram и уведомления</h2><p>Telegram используется для авторизации пользователей и отправки уведомлений, связанных с работой приложения и заказами.</p><p>Для получения уведомлений пользователь должен запустить бота T2 Giga в Telegram и связать его с приложением предусмотренным способом.</p><p>Пользователь может прекратить получение сообщений бота командой <code>/stop</code>. Отключение сообщений бота само по себе не означает удаление профиля, истории заказов или других ранее сохранённых данных.</p>
 <h2>5. Хранение и обработка данных</h2><p>Для работы T2 Giga используются сторонние технические средства и сервисы, обеспечивающие работу приложения, хранение и обработку информации, авторизацию, безопасность и отправку уведомлений.</p><p>Доступ к данным предоставляется только в объёме, необходимом для работы приложения и выполнения соответствующих задач.</p><p>Владелец проекта имеет доступ к информации, необходимой для обработки заказов, управления приложением и рассмотрения обращений.</p><p>Данные пользователей не предназначены для публичного размещения.</p>
 <h2>6. Передача данных</h2><p>Данные могут обрабатываться сторонними техническими сервисами в объёме, необходимом для обеспечения работы приложения.</p><p>Данные могут быть предоставлены уполномоченным государственным органам, если такая обязанность предусмотрена законодательством.</p><p>Данные не передаются третьим лицам для самостоятельного использования в рекламных целях без соответствующих законных оснований.</p>
 <h2>7. Сроки хранения</h2><p>Персональные данные хранятся в течение срока, необходимого для достижения целей их обработки, исполнения обязательств, ведения истории заказов и защиты законных интересов сторон.</p><p>После достижения целей обработки данные удаляются или обезличиваются, если их дальнейшее хранение не требуется законодательством Российской Федерации.</p>
 <h2>8. Права пользователей</h2><p>Пользователь может обратиться с запросом:</p><ul><li>о предоставлении информации об обрабатываемых данных;</li><li>об исправлении неточных сведений;</li><li>об удалении данных, если для их дальнейшего хранения нет законных оснований;</li><li>о прекращении определённых видов обработки, если это допускается законодательством.</li></ul><p>Некоторые сведения о заказах могут сохраняться после обращения пользователя, если это необходимо для учёта операций, исполнения обязательств или защиты прав сторон.</p>
 <h2>9. Защита информации</h2><p>Для защиты данных применяются технические и организационные меры, направленные на предотвращение несанкционированного доступа, изменения, раскрытия или уничтожения информации.</p><p>Доступ к служебным данным ограничивается в соответствии с назначением и правами доступа.</p>
 <h2>10. Обращения по вопросам конфиденциальности</h2><p>По вопросам обработки, исправления или удаления персональных данных пользователь может обратиться в поддержку T2 Giga.</p><p>{contact}</p><p>При обращении рекомендуется указать Telegram-аккаунт и, если вопрос связан с заказом, его номер.</p>
 </div></>;
 return <><SectionTitle eyebrow="ДОКУМЕНТЫ" title="Условия покупки" description="Порядок оформления, оплаты и сопровождения заказов T2 Giga."/><div className="help-block legal-document">
 <p><b>Редакция:</b> 26 декабря 2026 года.</p>
 <h2>1. Общие положения</h2><p>T2 Giga — проект, предназначенный для оформления заказов на передачу гигабайтов абонентам оператора T2.</p><p>T2 Giga является названием проекта, а не отдельным юридическим лицом.</p><p>Оформляя заказ, покупатель подтверждает, что ознакомился с настоящими условиями.</p>
 <h2>2. Оформление заказа</h2><p>Для оформления заказа покупатель выбирает доступного поставщика и пакет гигабайтов, проверяет объём, стоимость и наличие, при необходимости применяет промокод и подтверждает создание заказа в приложении.</p><p>После создания заказ отображается в разделе «Мои заказы» и получает соответствующий статус.</p><p>Создание заказа не означает, что покупатель уже оплатил его или получил гигабайты. Сначала заказ должен быть проверен и подтверждён владельцем проекта.</p>
 <h2>3. Цена и оплата</h2><p>Стоимость заказа и применённая скидка отображаются в приложении до его создания.</p><p>После подтверждения заказа покупателю направляются инструкции с суммой, доступными способами оплаты и номером для оплаты — в Telegram и в разделе уведомлений приложения.</p><p>Оплата не производится автоматически через приложение. Покупатель самостоятельно выполняет перевод по актуальным инструкциям конкретного заказа и направляет в поддержку подтверждение оплаты и номер телефона T2 для передачи гигабайтов. Владелец вручную проверяет поступление средств и отмечает заказ оплаченным.</p>
 <h2>4. Промокоды</h2><p>Промокоды могут иметь ограничения по сроку действия, доступным пакетам, минимальной сумме заказа и другим условиям акции.</p><p>Условия применения промокода и размер скидки отображаются при оформлении заказа.</p>
 <h2>5. Резервирование гигабайтов</h2><p>После создания заказа выбранный объём учитывается как зарезервированный.</p><p>Резерв сохраняется до обработки заказа владельцем. Истечение времени само по себе не приводит к автоматической отмене заказа.</p><p>Обработка заказов, изменение их статусов и освобождение резервов выполняются владельцем вручную.</p>
 <h2>6. Подтверждение и передача гигабайтов</h2><p>После проверки владелец подтверждает заказ. Покупатель получает инструкции по оплате в Telegram и в разделе уведомлений приложения, затем направляет подтверждение оплаты и номер телефона T2 в поддержку.</p><p>Владелец вручную проверяет поступление средств, отмечает заказ оплаченным и самостоятельно отправляет гигабайты покупателю.</p><p>Возможность получения гигабайтов зависит от тарифа покупателя, технических возможностей и действующих условий оператора T2.</p><h3>Особенности передачи гигабайтов</h3><p>T2 Giga организует оформление заказа и передачу интернет-трафика покупателю. Фактическая передача гигабайтов осуществляется владельцем через услугу оператора T2 «Делитесь гигабайтами».</p><p>Возможность получения гигабайтов зависит от тарифа покупателя и действующих ограничений оператора.</p><p>Полученный пакет действует 7 дней. Продление срока до 30 дней за дополнительную плату выполняется покупателем самостоятельно через приложение или личный кабинет T2 и оплачивается отдельно оператору.</p><p>T2 Giga не является оператором связи и не устанавливает правила предоставления услуги «Делитесь гигабайтами».</p>
 <h2>7. Отмена заказа</h2><p>Заказ может быть отменён владельцем. Причина отмены отображается покупателю в уведомлении или сведениях о заказе, если она указана.</p><p>Если покупатель хочет отказаться от заказа или изменить его, ему необходимо обратиться в поддержку.</p><p>Истечение информационного срока резерва само по себе не означает автоматическую отмену заказа.</p>
 <h2>8. Возврат и спорные ситуации</h2><p>Покупатель не может самостоятельно отменить оплаченный заказ. Решение об отмене такого заказа принимает только владелец и указывает причину отмены, которая направляется покупателю.</p><p>Если владелец отменяет заказ, по которому оплата уже подтверждена, покупателю полагается полный возврат фактически полученной суммы. Возврат выполняется вручную вне приложения. До подтверждения фактического перевода заказ имеет статус «Отменён», а после фиксации владельцем подтверждения возврата — «Возвращён».</p><p>При обращении в поддержку укажите номер заказа, опишите ситуацию и приложите подтверждение оплаты, если оно имеется. Эти условия не ограничивают права покупателя, предоставленные ему применимым законодательством.</p><p>Настоящие условия не ограничивают права покупателя, предоставленные ему законом.</p>
 <h2>9. Поддержка</h2><p>По всем вопросам, связанным с оформлением заказа, оплатой, передачей гигабайтов, отменой и возвратом, обращайтесь в поддержку T2 Giga.</p><p>{contact}</p>
 </div></>;
}

function SavingsPotPage({authenticated,isOwner}:{authenticated:boolean;isOwner:boolean}) {
  const [data,setData]=useState<any>(null);
  const [ownerData,setOwnerData]=useState<any>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [refreshKey,setRefreshKey]=useState(0);
  const [prizeChoice,setPrizeChoice]=useState("ozon");
  const [savingPrize,setSavingPrize]=useState<number|null>(null);
  const [drawing,setDrawing]=useState(false);
  const [message,setMessage]=useState("");
  useEffect(()=>{
    let active=true;
    async function load(){
      if(!supabase){setError("Нет подключения к базе данных.");setLoading(false);return;}
      setLoading(true);setError("");
      try{
        const {data:publicState,error:publicError}=await supabase.rpc("savings_pot_public_state");
        if(publicError)throw publicError;
        let privateState=null;
        if(isOwner){
          const {data:ownerState,error:ownerError}=await supabase.rpc("savings_pot_owner_state");
          if(ownerError)throw ownerError;
          privateState=ownerState;
        }
        if(active){setData(publicState);setOwnerData(privateState);}
      }catch{
        if(active)setError("Не удалось загрузить данные копилки. Проверьте, что миграции копилки применены в Supabase.");
      }finally{if(active)setLoading(false);}
    }
    void load();
    return ()=>{active=false;};
  },[isOwner,refreshKey]);
  const drawPot=async()=>{
    if(!supabase||drawing||balance<target)return;
    if(!window.confirm("Начать розыгрыш? Победитель будет выбран случайно, а текущий список участников зафиксируется."))return;
    setDrawing(true);setMessage("");
    try{
      const {data:result,error}=await supabase.rpc("savings_pot_draw");
      if(error)throw error;
      setMessage("Розыгрыш №"+result.cycle_number+" завершён. Победитель: "+result.winner_display_name+".");
      setRefreshKey(v=>v+1);
    }catch{setMessage("Не удалось провести розыгрыш. Проверьте сумму копилки и повторите.");}
    finally{setDrawing(false);}
  };
  const saveActualPrize=async(cycleNumber:number)=>{
    if(!supabase||savingPrize!==null)return;
    setSavingPrize(cycleNumber);setMessage("");
    try{
      const {error}=await supabase.rpc("savings_pot_set_actual_prize",{p_cycle_number:cycleNumber,p_prize_choice:prizeChoice});
      if(error)throw error;
      setMessage("Фактически выданный приз сохранён в архиве.");
      setRefreshKey(v=>v+1);
    }catch{setMessage("Не удалось сохранить выданный приз. Попробуйте ещё раз.");}
    finally{setSavingPrize(null);}
  };
  const active=data?.active;
  const balance=Number(active?.balance_kopecks??0);
  const target=Number(active?.target_kopecks??50000);
  const progress=target>0?Math.min(100,balance/target*100):0;
  const prizeLabels:Record<string,string>={ozon:"Сертификат Ozon",wildberries:"Сертификат Wildberries",yandex_market:"Сертификат Яндекс Маркета",cash:"Денежный приз"};
  const prizeOptions=<><option value="ozon">Сертификат Ozon</option><option value="wildberries">Сертификат Wildberries</option><option value="yandex_market">Сертификат Яндекс Маркета</option><option value="cash">Денежный приз</option></>;
  return <>
    <SectionTitle eyebrow="АКЦИЯ · РОЗЫГРЫШ ПРИЗОВ" title="Счастливая копилка" description="Участвуй и получи шанс на розыгрыш приза"/>
    <section className="savings-event-hero" aria-label="Счастливая копилка — общий призовой фонд"><img src="/t2giga/events/happy-pot-header.webp" alt="Счастливая копилка — общий призовой фонд"/></section>
    <section className="pot-current">
      <div className="pot-kicker">ТЕКУЩИЙ ПРИЗОВОЙ ФОНД</div>
      <div className="pot-balance">{money(balance/100)} <span>из {money(target/100)}</span></div>
      <div className="pot-track"><i style={{width:progress+"%"}}/></div>
      <p>{Number(active?.rollover_kopecks??0)>0?"В текущем цикле учтён перенос "+money(Number(active.rollover_kopecks)/100)+" из предыдущего розыгрыша.":balance>=target?"Цель достигнута — скоро определится победитель.":"Розыгрыш состоится, когда фонд достигнет 500 ₽."}</p>
      {isOwner&&balance>=target&&<button className="button button-primary" disabled={drawing} onClick={()=>void drawPot()}>{drawing?"Проводим розыгрыш…":"Начать розыгрыш"}</button>}
    </section>
    <section className="savings-rules">
      <div className="savings-rules-heading"><span>АКЦИЯ</span><h2>Как участвовать</h2></div>
      <div className="savings-rule">
        <b><span>01</span> Пополняй копилку</b>
        <p>Если платишь за заказ больше его стоимости, разница поступает в общий призовой фонд.</p>
      </div>
      <div className="savings-rule">
        <b><span>02</span> Получай шанс на приз</b>
        <p>Для участия укажи публичное имя в профиле и дождись его одобрения.</p>
      </div>
      <div className="savings-rule">
        <b><span>03</span> Выигрывай приз</b>
        <p>Когда в копилке заполнится цель, победитель будет выбран случайно. Победителю вручается приз на выбор: сертификат Ozon, Wildberries, Яндекс Маркета или денежный приз.</p>
      </div>
      <div className="savings-rule savings-rule-final">
        <b><span>04</span> Следующий розыгрыш</b>
        <p>После розыгрыша начинается новый цикл. Неиспользованный остаток фонда переносится дальше, а участие нужно получить заново.</p>
      </div>
    </section>
    {!authenticated&&<p className="hint">Войдите через Telegram, чтобы участвовать в акции и указать публичное имя в профиле.</p>}
    {message&&<p className="hint" role="status">{message}</p>}
    <div className="pot-section-heading"><h2>Итоги розыгрышей</h2><button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)}>Обновить</button></div>
    {loading?<p className="hint">Загружаем данные копилки…</p>:error?<div className="admin-message admin-error" role="alert">{error}<button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)}>Повторить</button></div>:
      (data?.archive??[]).length===0?<div className="empty-panel"><Star/><b>Первый розыгрыш ещё впереди</b><span>Здесь появятся имена победителей и сведения о выданных призах.</span></div>:
      <div className="pot-archive">{(data.archive as any[]).map((cycle:any)=><article className="pot-result" key={cycle.cycle_number}>
        <div className="pot-result-top"><b>Розыгрыш №{cycle.cycle_number}</b><span>{cycle.completed_at?new Date(cycle.completed_at).toLocaleDateString("ru-RU"):""}</span></div>
        <div className="pot-winner"><span>Победитель</span><strong>{cycle.winner_display_name}</strong></div>
        <div className="pot-result-meta"><span>Фонд: {money(Number(cycle.drawn_amount_kopecks??cycle.balance_kopecks)/100)}</span><span>Участников: {cycle.participant_count}</span></div>
        <p className="pot-prize">{cycle.prize_choice?"Выданный приз: "+(prizeLabels[cycle.prize_choice]??cycle.prize_choice):"Приз ещё не отмечен владельцем."}</p>
        {isOwner&&!cycle.prize_choice&&<div className="pot-prize-picker"><b>Какой приз фактически получил победитель?</b><select className="field" value={prizeChoice} onChange={event=>setPrizeChoice(event.target.value)}>{prizeOptions}</select><button className="button button-primary" disabled={savingPrize===cycle.cycle_number} onClick={()=>void saveActualPrize(Number(cycle.cycle_number))}>{savingPrize===cycle.cycle_number?"Сохраняем…":"Сохранить выданный приз"}</button></div>}
      </article>)}</div>}
    {isOwner&&<section className="pot-owner-panel">
      <h2>Список участников — только для владельца</h2>
      <p className="hint">Имена участников и история участия не отображаются другим покупателям.</p>
      {ownerData?.participants?.length? <div className="pot-participants">{ownerData.participants.map((person:any)=><div key={person.customer_id}><b>{person.public_display_name}</b><small>Участник текущего цикла · {new Date(person.joined_at).toLocaleDateString("ru-RU")}</small></div>)}</div>:<p className="hint">В текущем цикле участников пока нет.</p>}
      {(ownerData?.archive??[]).map((cycle:any)=><details className="pot-private-cycle" key={cycle.cycle_number}><summary>Участники розыгрыша №{cycle.cycle_number} — {cycle.participants?.length??0}</summary><div className="pot-participants">{(cycle.participants??[]).map((person:any)=><div key={person.customer_id}><b>{person.public_display_name}</b><small>{new Date(person.joined_at).toLocaleDateString("ru-RU")}</small></div>)}</div></details>)}
    </section>}
  </>;
}

function ReviewsPage({suppliers}:{suppliers:Supplier[]}) {
  const [published,setPublished] = useState<any[]>([]);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [refreshKey,setRefreshKey] = useState(0);
  const [historical,setHistorical] = useState<Review[]>([]);
  useEffect(()=>{
    let active=true;
    async function load(){
      setLoading(true);
      setError("");
      try {
        if(!supabase) throw new Error("Нет подключения к Supabase.");
        const [reviewsResult,historyResult]=await Promise.all([
          supabase.from("reviews").select("id,supplier_id,order_id,rating,body,author_name,is_anonymous,created_at,deal_outcome,order:orders!reviews_order_customer_supplier_fkey(gigabytes)").eq("is_published",true).order("created_at",{ascending:false}).limit(100),
          supabase.from("historical_reviews").select("author,review_date,package_label,body,supplier_id").eq("is_published",true).order("source_order")
        ]);
        if(reviewsResult.error) throw reviewsResult.error;
        if(historyResult.error) throw historyResult.error;
        const enriched=(reviewsResult.data??[]).map((review:any)=>({...review,gigabytes:review.order?.gigabytes??null}));
        if(active){setPublished(enriched);setHistorical((historyResult.data??[]) as Review[]);}
      } catch(error) {
        if(active){
          setPublished([]);
          setError("Не удалось загрузить опубликованные отзывы: "+(error instanceof Error?"внутренняя ошибка":"внутренняя ошибка"));
        }
      } finally {
        if(active)setLoading(false);
      }
    }
    void load();
    return ()=>{active=false;};
  },[refreshKey]);
  return <><SectionTitle eyebrow="ОТЗЫВЫ" title="Отзывы покупателей" description="Исторические отзывы сохранены отдельно. Новые отзывы появляются после проверки и одобрения владельцем."/>
    <div className="review-list">{published.map(review=>{
      const supplier=suppliers.find(item=>item.id===review.supplier_id);
      return <article className="review" key={review.id}>
        <div className="review-person">
          <img loading="lazy" decoding="async" className="review-page-avatar" src={avatarUrl("anonymous_user")} alt="Анонимный покупатель"/>
          <div className="review-person-meta"><b>{review.is_anonymous?"Анонимный покупатель":review.author_name||"Покупатель"}</b><small>{new Date(review.created_at).toLocaleDateString("ru-RU")}</small></div>
        </div>
        <div className="review-details">
          <div className="review-product-row"><span className="review-stars" aria-label={`Оценка ${review.rating} из 5`}>{"★".repeat(Number(review.rating))}{"☆".repeat(5-Number(review.rating))}</span><span className="review-package">{review.gigabytes?`${review.gigabytes} ГБ`:"Объём не указан"}</span></div>
          <div className="review-supplier">Продавец: {supplier?.name??"Не указан"}</div>
        </div>
        <p>{review.body}</p>
      </article>;
    })}{loading&&<p className="hint">Загружаем новые отзывы…</p>}
    {error&&<div className="admin-message admin-error" role="alert">{error}<button className="button button-outline small" onClick={()=>setRefreshKey(v=>v+1)}>Повторить загрузку</button></div>}
    {published.length===0&&!loading&&!error&&<p className="hint">Новых опубликованных отзывов пока нет.</p>}
    {historical.map((r,i)=>{const supplier=suppliers.find(item=>item.id===r.supplier_id);return <article className="review" key={"history-"+i}>
      <div className="review-person">
        <img loading="lazy" decoding="async" className="review-page-avatar" src={avatarUrl(reviewAvatarFile(r.author))} alt={`Аватар ${r.author}`}/>
        <div className="review-person-meta"><b>{r.author}</b><small>{r.review_date}</small></div>
      </div>
      <div className="review-details">
        <div className="review-product-row"><span className="review-stars" aria-label="Оценка 5 из 5">★★★★★</span><span className="review-package">{r.package_label}</span></div>
        <div className="review-supplier">Продавец: {supplier?.name??"Не указан"}</div>
      </div>
      <p>{r.body}</p>
    </article>;})}</div>
  </>;
}
function LogPage() {return <><SectionTitle eyebrow="ПРОЗРАЧНОСТЬ" title="Журнал продаж" description="Публичные записи будут появляться после фактической передачи гигабайтов."/><div className="empty-panel"><History/><b>Пока нет новых событий</b><span>Исторические объёмы не превращаются в фиктивные записи журнала.</span></div></>}
function EmptyPage({title,text}:{title:string;text:string}) {return <><SectionTitle eyebrow="ЛИЧНЫЙ РАЗДЕЛ" title={title} description={text}/><div className="empty-panel"><ShieldCheck/><b>Требуется вход через Telegram</b><span>Подключение авторизации будет выполнено на следующем этапе.</span></div></>}