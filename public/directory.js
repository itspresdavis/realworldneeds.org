import { createCatalogLoader } from "./catalog-request.js";
import { normalizeSearch as normalize, querySearchTokens as queryTokens, createIndexedSearchMatcher } from "../src/utils/search.js";
import { createResultRow } from "./directory-results.js";
import { readDirectoryState, writeDirectoryState, restoreDirectoryView } from "./directory-state.js";
const {score:scoreRecord,prepare:prepareRecord}=createIndexedSearchMatcher();
let geography;
const root=document.querySelector("[data-directory-search]");
if(root){
const listen=(node,type,callback,options)=>node?.addEventListener(type,callback,options);
const control=key=>root.querySelector(`[data-directory-${key}]`);
const input=control("query"),place=control("place");
const startup=root.rwnDirectoryStartup||{};let composing=Boolean(startup.composing);
document.dispatchEvent(new Event("rwn-directory-ready"));delete root.rwnDirectoryStartup;
const clear=control("clear");
const retry=control("retry");
const showRetry=(visible,busy=false)=>{
  if(!retry)return;
  const focused=document.activeElement===retry;
  retry.hidden=!visible;
  retry.setAttribute("aria-disabled",String(busy));
  if(!visible&&focused)input?.focus();
};
const country=control("country");
const access=control("access"), show=control("show");
if(access) access.disabled=false;
if(show) show.hidden=false;
const need=control("need");
const count=control("count");
const announce=text=>{if(count)count.textContent=text;};
const chips=control("categories");
const shell=root.closest(".directory-shell");
const pageRecords=[...document.querySelectorAll(".directory-records > .directory-record")];
const make=tag=>document.createElement(tag),format=value=>value.toLocaleString();
const cancelInput=()=>clearTimeout(inputTimer);
const collator=new Intl.Collator(undefined,{sensitivity:"base"});
const BATCH=60,pagePath=location.pathname;
const readState=()=>readDirectoryState(history.state,pagePath);
const currentScope=pagePath.replace(/\/page\/\d+\/?$/,"").replace(/\/$/,"")||"/directory";
const releaseVersion=new URL(import.meta.url).searchParams.get("v");
const searchIndexUrl=`/data/search-index.json${releaseVersion?`?v=${encodeURIComponent(releaseVersion)}`:""}`;
let labels=[...new Set((need?[...need.options].map(option=>option.value):pageRecords.flatMap(record=>[...record.querySelectorAll(".directory-aid li")].map(item=>item.textContent.trim()))).filter(value=>value))].sort(collator.compare);
let activeCategory="",generation=0,activeMatches=[],visibleCount=0,scopedCount=0;
let restored,saved=readState(),restorePending=false,browse=false,activePage=true;
const remember=(scroll=window.scrollY)=>writeDirectoryState(history,pagePath,{...(restorePending?restored:{shown:visibleCount,scroll,focus:document.activeElement?.closest?.('a[href^="/service/"]')?.getAttribute("href")||""}),query:input?.value||"",category:activeCategory,country:country?.value||"",access:access?.value||""});
// Passive intent refreshes keep the restored view until a visitor acts.
const stopRestore=()=>{restorePending=false;restored=null;};
for(const type of ["pointerdown","keydown","wheel","touchstart"])listen(window,type,stopRestore,{passive:true});
listen(window,"pagehide",()=>{remember();activePage=false;generation++;cancelInput();loadCatalog.retry();});
listen(document,"click",event=>{if(event.target.closest?.('a[href$="#saved"]')&&location.hash!=="#saved")saved=remember();},true);
if(country)country.disabled=false;
if(need)need.disabled=false;
// Keep older cached documents usable during upgrades.
const clone=key=>control(key)?.content.firstElementChild.cloneNode(true);
const notice=clone("notice")||make("p");
notice.id="offlineDirectoryNotice";notice.hidden=true;notice.setAttribute("role","status");notice.tabIndex=-1;
if(!notice.textContent)notice.textContent="Offline copy. Reconnect before travel.";
root.insertAdjacentElement("beforebegin",notice);
const results=clone("results")||make("section");
results.hidden=true;results.className="directory-global-results";results.setAttribute("aria-label","Directory search results");
if(!results.childElementCount)results.innerHTML='<span data-global-summary></span><div data-global-list></div><button type="button" data-directory-more></button>';
root.insertAdjacentElement("afterend",results);
const resultPart=key=>results.querySelector(`[data-${key}]`);
const resultList=resultPart("global-list"),resultSummary=resultPart("global-summary"),more=resultPart("directory-more");
const renderNext=(batch=BATCH)=>{const rows=activeMatches.slice(visibleCount,visibleCount+batch).map(resultRow);resultList.append(...rows);visibleCount+=rows.length;const remaining=activeMatches.length-visibleCount;more.hidden=!remaining;more.textContent=`Show ${Math.min(remaining,BATCH)} more listings`;resultSummary.textContent=`${format(visibleCount)} of ${format(activeMatches.length)} matches · ${format(scopedCount)} listings`;return rows[0];};
listen(more,"click",()=>{renderNext()?.querySelector("a")?.focus();remember();});
const showConnectivityState=()=>{if(!notice.dataset.networkState)notice.hidden=navigator.onLine;};
const scopedRecords=payload=>currentScope==="/directory"?payload.records:(payload.scopes[currentScope]||[]).map(index=>payload.records[index]).filter(value=>value);
const renderChips = () => {
  const expected = ["", ...labels];
  for (const node of [chips, need]) {
    if (!node) continue;
    const select = node === need;
    const value = child => select ? child.value : child.dataset.directoryCategory;
    if (JSON.stringify([...node.children].map(value)) !== JSON.stringify(expected)) {
      node.replaceChildren(...expected.map(value => {
        const item = make(select ? "option" : "button");
        item.textContent = value || "All help";
        if (select) item.value = value;
        else { item.type = "button"; item.dataset.directoryCategory = value;
          item.dataset.icon = ({Food:"food", Water:"water", Clothing:"clothing", Health:"health", Hygiene:"hygiene", Navigation:"referral", Shelter:"shelter"})[value] || "all"; }
        return item;
      }));
    }
    if (select) node.value = labels.find(label => normalize(label) === activeCategory) || "";
    else for (const button of node.children) button.setAttribute("aria-pressed", String(normalize(value(button)) === activeCategory));
  }
};
const syncCategoryLabels = names => {
  const full = [...names].filter(Boolean).sort(collator.compare);
  if (JSON.stringify(full) === JSON.stringify(labels)) return;
  labels = full;
  renderChips();
};
const loadCatalog=createCatalogLoader(searchIndexUrl,true);
const clearGlobalResults=()=>{activeMatches=[];visibleCount=0;more.hidden=true;results.hidden=true;resultList.replaceChildren();shell?.classList.remove("has-global-search");announce(root.dataset.total ? `${format(Number(root.dataset.total))} listings in this directory` : `${format(pageRecords.length)} listings on this page`);};
const resultRow=record=>createResultRow(record,notice);
const restoreView=()=>{if(!restorePending||shell?.classList.contains("has-saved-view"))return;restoreDirectoryView(results.hidden?shell:resultList,restored,browse?input:null);restorePending=false;};
const queueView=v=>requestAnimationFrame(()=>v===generation&&restoreView());
let lastOnline, lastPayload, scopedRows, byName, categoryNames, latest, previousQuery;
const yieldToBrowser = () => globalThis.scheduler?.yield?.() ?? new Promise(resolve => setTimeout(resolve, 0));
const prepareScope = payload => {
  if (payload === lastPayload) return;
  lastPayload = payload;
  scopedRows = scopedRecords(payload);
  byName = null;
  categoryNames = new Map();
  for (const row of scopedRows) for (const label of row.categoryLabels) {
    if (!categoryNames.has(label)) categoryNames.set(label, normalize(label));
  }
  syncCategoryLabels(categoryNames.keys());
};

// View results joins the pending search or reuses its finished rows.
const apply = force => {
  if (!activePage || composing && !force) return;
  const ready = search();
  latest = { ready, generation };
  return ready;
};
const search = async () => {
  const intent = root.rwnIntent?.render();
  const query = intent?.query ?? [input?.value, place?.value].join(" ").trim();
  // Preserve token identity for the matcher's per-record score cache.
  if (previousQuery?.query !== query) previousQuery = { query, tokens: queryTokens(query) };
  const { tokens } = previousQuery;
  const filter = access?.value, area = country?.value;
  const filtering = Boolean(tokens.length || intent?.area || activeCategory || area || filter);
  const version = ++generation;
  if (clear) clear.hidden = !input?.value && !place?.value && !activeCategory && !area && !filter;
  root.classList.toggle("has-filter", filtering);
  if (!filtering) {
    showRetry(false);
    clearGlobalResults();
    queueView(version);
    remember();
    return;
  }
  showRetry(document.activeElement === retry, true);
  announce("Searching this directory…");
  try {
    const payload = await loadCatalog();
    if (version !== generation) return;
    showRetry(false);
    prepareScope(payload);
    const matches = [];
    const geographic = Boolean(intent?.place || intent?.area);
    byName ||= [...scopedRows].sort((a,b) => collator.compare(a.name,b.name));
    scopedCount = 0;
    let slice = performance.now(), scanned = 0;
    for (const record of byName) {
      // Count scanned rows, including those skipped by filters.
      if ((++scanned & 127) === 0 && performance.now() - slice > 7) {
        await yieldToBrowser();
        if (version !== generation) return;
        slice = performance.now();
      }
      if (area && record.country !== area) continue;
      scopedCount++;
      if (filter === "direct" && (record.kind !== "direct" || record.sourceStatus) ||
          filter === "locator" && record.kind === "direct" ||
          filter === "free" && !(record.free || record.costLabel === "Free") ||
          activeCategory && !record.categoryLabels.some(label => categoryNames.get(label) === activeCategory)) continue;
      if (geographic && !root.rwnIntent.matches(record, prepareRecord(record))) continue;
      const score = tokens.length ? scoreRecord(record, tokens) : 0;
      if (score >= 0) matches.push({record, score});
    }
    // Stable sort keeps alphabetical ties without re-collating every keystroke.
    matches.sort((a,b) => Boolean(a.record.sourceStatus) - Boolean(b.record.sourceStatus) || b.score - a.score);
    // A worker refreshing identical bytes must not replace a pressed link.
    const same = visibleCount && !restorePending && lastOnline === navigator.onLine &&
      matches.length === activeMatches.length && matches.every(({record}, i) =>
        i >= visibleCount || record === activeMatches[i] ||
        record.id === activeMatches[i].id && JSON.stringify(record) === JSON.stringify(activeMatches[i]));
    lastOnline = navigator.onLine;
    activeMatches = matches.map(match => match.record);
    if (tokens.length || geography) (geography ||= import("./directory-geography.js?v="+(releaseVersion||""))).then(module => {
      if (version === generation) module.renderGeographyHint(results,activeMatches,tokens,normalize);
    }).catch(()=>{});
    if (!same) { visibleCount = 0; resultList.replaceChildren(); }
    renderNext(same ? 0 : BATCH);
    if (restorePending && restored) {
      const total = Math.min(restored.shown, activeMatches.length);
      while (restorePending && visibleCount < total) {
        if (performance.now() - slice > 7) {
          await yieldToBrowser();
          if (version !== generation || !restorePending) break;
          slice = performance.now();
        }
        renderNext();
      }
      if (version !== generation) return;
      queueView(version);
    }
    if (!matches.length) {
      const empty = control("empty")?.content.firstElementChild.cloneNode(true) || make("div");
      empty.className = "directory-global-empty";
      if (!empty.childElementCount) empty.textContent = "No matches. Clear filters.";
      const fewer = empty.querySelector("[data-fewer-words]");
      if (fewer) {
        fewer.hidden = !input?.value;
        fewer.onclick = () => { input.value = ""; apply(); input.focus(); };
      }
      listen(empty.querySelector("[data-clear-all]"), "click", reset);
      resultList.append(empty);
    }
    results.hidden = false;
    shell?.classList.add("has-global-search");
    announce(matches.length ? `${format(matches.length)} matching ${matches.length===1 ? "listing" : "listings"}${navigator.onLine ? "" : " · offline copy"}` : "No matching listings");
    if (!restorePending) remember();
  } catch {
    if (version !== generation) return;
    clearGlobalResults();
    restoreView();
    showRetry(true);
    announce("Search unavailable. Browse below or retry.");
  }
};
const reset=()=>{cancelInput();if(input)input.value="";if(place)place.value="";root.rwnIntent?.restore(null);activeCategory="";if(country)country.value="";if(access)access.value="";stopRestore();renderChips();apply(true);input?.focus();remember();};
let inputTimer;
listen(access,"change",()=>{cancelInput();stopRestore();apply();});
listen(country,"change",()=>{cancelInput();stopRestore();apply();});
listen(need,"change",()=>{cancelInput();stopRestore();activeCategory=normalize(need.value);renderChips();apply();});
const inSaved=()=>location.hash==="#saved"||shell?.classList.contains("has-saved-view");
const restore=event=>{if(inSaved()){stopRestore();return;}const entry=startup.edited?saved=remember(startup.scroll):readState();startup.edited=false;browse=event?.detail==="browse";restored=entry||(browse?saved:null);if(!restored){stopRestore();return;}event?.preventDefault?.();cancelInput();restorePending=true;input.value=restored.query;activeCategory=restored.category;if(access)access.value=restored.access||"";if(country){country.value=restored.country;if(country.value){const filter=country.closest("details");if(filter)filter.open=true;}}renderChips();if(!entry)writeDirectoryState(history,pagePath,restored);apply();};
listen(window,"popstate",restore);
listen(window,"pageshow",event=>{activePage=true;if(event.persisted)restore();});
listen(window,"rwn-directory-restore",restore);
listen(root,"rwn-directory-intent",()=>{if(inSaved())return;cancelInput();restorePending=Boolean(restored);apply();});
listen(navigator.serviceWorker,"controllerchange",()=>{loadCatalog.reset();places?.list.remove();places=null;generation++;cancelInput();apply();});
const jumpToResults = async () => {
  cancelInput();
  stopRestore();
  const ready = latest?.generation === generation && retry?.hidden !== false ? latest.ready : apply(true);
  const current = generation;
  await ready;
  if(current!==generation || retry && !retry.hidden) return;
  const target = results.hidden ? document.getElementById("directory-results") : results.querySelector(".directory-global-results__heading");
  target?.focus({preventScroll:true});
  target?.scrollIntoView({block:"start"});
  remember();
};
listen(show, "click", jumpToResults);
for (const tool of ["directory-edit","directory-return"]) listen(resultPart(tool), "click", () => {
  input.focus({preventScroll:true});
  root.scrollIntoView({block:"start"});
});
for(const field of [input,place]) {
  listen(field,"keydown",e=>{
    if(e.isComposing || composing) return;
    if(e.key==="Enter") {e.preventDefault();jumpToResults();}
    if(e.key==="Escape" && field===place){e.preventDefault();reset();}
  });
}
const queueInput=event=>{if(event?.target===place)place.rwnEdited=1;stopRestore();generation++;cancelInput();if(!composing&&!event?.isComposing)inputTimer=setTimeout(apply,80);};
// Warm the local index on focus, never transmit typed text.
let places;
const suggestPlaces = () => {
  if (!places || !place || document.activeElement !== place) return;
  const prefix=normalize(place.value);
  places.list.replaceChildren();
  if(prefix.length < 2 || /^\d/.test(prefix)) return;
  for (const [name, value] of places.options) {
    if(!name.startsWith(prefix) || name===prefix)continue;
    const option=make("option");
    option.value=value;
    places.list.append(option);
    if(places.list.children.length===6) break;
  }
};
listen(place, "input", suggestPlaces);
for (const field of [input,place]) listen(field,"focus",()=>{
  loadCatalog().then(payload=>{
    if (!activePage) return;
    prepareScope(payload);
    if (field!==place || places) return;
    const list=make("datalist");
    list.id="directory-towns";
    const values = new Set(scopedRows.filter(r=>r.kind==="direct").map(r=>r.place));
    places={list,options:[...values].sort(collator.compare).map(value=>[normalize(value),value])};
    place.setAttribute("list",list.id);
    root.append(list);
    suggestPlaces();
  }).catch(()=>{});
},{once:true});
for(const field of [input,place]){listen(field,"input",queueInput);for(const type of ["compositionstart","compositionend"])listen(field,type,event=>{composing=type==="compositionstart";queueInput(event);});}listen(input,"keydown",event=>{if(event.key==="Escape"&&!composing&&!event.isComposing){event.preventDefault();reset();}});listen(clear,"click",reset);listen(retry,"click",()=>{if(retry.getAttribute("aria-disabled")!=="true")apply();});listen(chips,"click",event=>{const button=event.target.closest("[data-directory-category]");if(!button)return;cancelInput();activeCategory=normalize(button.dataset.directoryCategory);renderChips();apply();});listen(document,"keydown",event=>{if(!event.altKey||(event.key!=="/"&&event.code!=="Slash")||event.metaKey||event.ctrlKey||event.defaultPrevented||event.isComposing)return;if(event.target?.matches?.("input,textarea")||event.target?.isContentEditable)return;event.preventDefault();input?.focus();});const connectivityChanged=()=>{showConnectivityState();loadCatalog.retry();if(!results.hidden||input?.value||place?.value||activeCategory||country?.value||access?.value)apply();};for(const type of ["online","offline","rwn-connection-restored"])listen(window,type,connectivityChanged);showConnectivityState();renderChips();clearGlobalResults();
if(startup.browse&&location.hash==="#directory-results"){if(!readState())startup.edited=true;restore({detail:"browse"});}else if(startup.edited||!readState()&&(startup.scroll!==undefined||input?.value||country?.value)){if(location.hash==="#saved")saved=remember(startup.scroll);else{startup.edited=false;apply();}}else restore();
}
if("serviceWorker" in navigator&&window.isSecureContext){const register=()=>navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(()=>{});if(document.readyState==="complete")register();else window.addEventListener("load",register,{once:true});}
