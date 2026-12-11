"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "../components/LanguageProvider";
import { EmptyState, MetricTile, PageHero, SectionHeader, TrustBar } from "../components/ProductUI";
import {
  readTrackedHistory,
  TRACKING_STORAGE_KEY,
  settleTrackedBet,
  deleteTrackedBet,
  clearTrackedBets
} from "../../lib/tracking-storage";
import { calculateTrackingStats, calculateProfitLoss, calculateCLV } from "../../lib/tracking-engine";
import { formatPercent } from "../../lib/analysis-engine";
import MatchStoryCard from "./MatchStoryCard";
import { fetchJson } from "../../lib/client-request.mjs";
import { readPaperScoreCheck } from "../../lib/paper-score-check-feedback.mjs";
import { loginHref } from "../../lib/auth-navigation.mjs";

function resultStyle(result) {
  if (result === "win") return "border-emerald-300/30 bg-emerald-300/10 text-emerald-200";
  if (result === "loss") return "border-rose-300/30 bg-rose-300/10 text-rose-200";
  if (result === "push") return "border-sky-300/30 bg-sky-300/10 text-sky-200";
  return "border-amber-300/30 bg-amber-300/10 text-amber-200";
}

function marketOnlyMode(value) {
  const mode = String(value || "").toLowerCase();
  return mode.includes("market") && (
    mode.includes("consensus") || mode.includes("benchmark") || mode.includes("implied")
  );
}

function marketOnlyEvidence(value = {}) {
  if (marketOnlyMode(value.modelMode)) return true;
  return /scorecaster-(?:betting-consensus|market-universe-v1|agent-v11-model-lab|events)/i.test(String(value.source || ""));
}

function normalizeLocalBet(bet = {}) {
  const marketOnly = marketOnlyEvidence(bet);
  return {
    ...bet,
    modelProbability: marketOnly ? null : bet.modelProbability ?? null,
    marketProbability: bet.marketProbability ?? (marketOnly ? bet.modelProbability : null)
  };
}

function getSafeLocalBets() {
  return readTrackedHistory().bets.map(normalizeLocalBet);
}

function normalizeCloudBet(bet = {}) {
  const raw = bet.raw_pick && typeof bet.raw_pick === "object" ? bet.raw_pick : {};
  const marketOnly = marketOnlyEvidence(raw);
  const result = bet.status === "won" ? "win" : bet.status === "lost" ? "loss" : ["push", "void"].includes(bet.status) ? "push" : "pending";
  return {
    id: bet.id,
    createdAt: bet.created_at,
    status: bet.status === "open" ? "open" : "settled",
    result,
    closingOdds: bet.closing_odds ?? "",
    match: bet.match || [bet.home_team, bet.away_team].filter(Boolean).join(" – ") || "Paper pick",
    selection: bet.label,
    odds: Number(bet.odds || 0),
    stake: Number(bet.stake || 0),
    edge: bet.edge,
    ev: bet.ev,
    confidence: bet.confidence,
    bookmaker: bet.bookmaker,
    market: bet.market,
    league: bet.league,
    homeTeam: bet.home_team,
    awayTeam: bet.away_team,
    sportKey: bet.sport,
    eventId: String(raw.eventId || "").trim(),
    modelProbability: marketOnly ? null : raw.modelProbability ?? null,
    marketProbability: raw.entryMarketProbability ?? raw.impliedProbability ?? (marketOnly ? raw.modelProbability : null),
    decision: raw.decision,
    riskWarnings: Array.isArray(raw.riskWarnings) ? raw.riskWarnings : [],
    cloudStatus: bet.status,
    cloud: true
  };
}

function parseClosingOdds(value) {
  const text = String(value ?? "").trim();
  if (!text) return { valid: true, value: null };
  const parsed = Number(text.replace(",", "."));
  return { valid: Number.isFinite(parsed) && parsed > 1, value: parsed };
}

async function payloadOf(response) {
  return response.json().catch(() => ({}));
}

export default function TrackingPage() {
  const { tr, t, locale } = useLanguage();
  const [bets, setBets] = useState([]);
  const [offlineBets, setOfflineBets] = useState(null);
  const portfolioRequest = useRef(null);
  const [filter, setFilter] = useState("all");
  const [sortOrder, setSortOrder] = useState("newest");
  const [storageMode, setStorageMode] = useState("loading");
  const [localCount, setLocalCount] = useState(0);
  const [localHealth, setLocalHealth] = useState("checking");
  const [monitor, setMonitor] = useState(null);
  const [closingDrafts, setClosingDrafts] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const currency = useMemo(() => new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }), [locale]);
  const money = (value) => currency.format(Number(value || 0));
  const resultLabel = (result) => result === "win"
    ? tr({ fi: "Voitto", en: "Win", es: "Victoria" })
    : result === "loss"
      ? tr({ fi: "Tappio", en: "Loss", es: "Derrota" })
      : result === "push"
        ? tr({ fi: "Palautus", en: "Push", es: "Nulo" })
        : tr({ fi: "Avoin", en: "Open", es: "Abierto" });

  const loadPortfolio = useCallback(async ({ silent = false } = {}) => {
    portfolioRequest.current?.abort();
    const controller = new AbortController();
    portfolioRequest.current = controller;
    if (!silent) setLoading(true);
    setOfflineBets(null);
    setError("");
    try {
      const betsResponse = await fetch("/api/cloud/bets", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
      const payload = await payloadOf(betsResponse);
      if (controller.signal.aborted) return;
      const local = readTrackedHistory();
      const localBets = local.bets.map(normalizeLocalBet);
      setLocalHealth(local.status);
      setLocalCount(localBets.length);
      if (betsResponse.status === 401) {
        setStorageMode(local.status === "ready" ? "local" : "local-protected"); setBets(localBets); setMonitor(null);
        setClosingDrafts(Object.fromEntries(localBets.map(bet => [bet.id, String(bet.closingOdds ?? "")])));
        return;
      }
      if (!betsResponse.ok || !payload.ok || !Array.isArray(payload.data)) throw new Error("Cloud history unavailable");
      const cloudBets = payload.data.map(normalizeCloudBet);
      setStorageMode("cloud"); setBets(cloudBets);
      setClosingDrafts(Object.fromEntries(cloudBets.map(bet => [bet.id, String(bet.closingOdds ?? "")])));
      // Optional monitoring must not delay access to the user's history.
      void fetchJson("/api/cloud/settlement-monitor", { signal: controller.signal, timeoutMs: 15000 }).then(
        monitorPayload => { if (!controller.signal.aborted) setMonitor(monitorPayload); },
        () => { if (!controller.signal.aborted) setMonitor(null); }
      );
    } catch {
      if (controller.signal.aborted) return;
      const local = readTrackedHistory();
      setLocalHealth(local.status); setLocalCount(local.bets.length);
      setStorageMode("unavailable"); setMonitor(null);
      // A failure cannot establish which account owns a previously loaded list.
      setBets([]); setClosingDrafts({});
      setError(tr({
        fi: "Tilin paperihistoria ei ole käytettävissä. Tämä ei tarkoita, että se olisi tyhjä.",
        en: "Account paper history is unavailable. This does not mean it is empty.",
        es: "El historial de la cuenta no está disponible. Esto no significa que esté vacío."
      }));
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }, [tr]);
  useEffect(() => { void loadPortfolio(); return () => portfolioRequest.current?.abort(); }, [loadPortfolio]);
  const showingOffline = storageMode === "unavailable" && offlineBets !== null;

  const readOfflineHistory = useCallback(() => {
    const local = readTrackedHistory();
    setLocalHealth(local.status);
    setLocalCount(local.bets.length);
    setOfflineBets(local.status === "ready" && local.bets.length ? local.bets.map(normalizeLocalBet) : null);
  }, []);

  useEffect(() => {
    if (!showingOffline) return;
    function onStorage(event) {
      if (event.key === TRACKING_STORAGE_KEY || event.key === null) readOfflineHistory();
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [showingOffline, readOfflineHistory]);

  function openOfflineHistory() {
    if (storageMode !== "unavailable" || loading || busy) return;
    readOfflineHistory();
  }

  function localStorageError() {
    const local = readTrackedHistory();
    setLocalHealth(local.status);
    setLocalCount(local.bets.length);
    if (storageMode === "local" && local.status !== "ready") {
      setStorageMode("local-protected"); setBets([]); setClosingDrafts({});
    }
    setError(tr({ fi: "Tallennus ei onnistunut. Päivitä historia ja yritä uudelleen.", en: "Saving failed. Refresh history and try again.", es: "No se pudo guardar. Actualiza el historial e inténtalo de nuevo." }));
  }

  function downloadOriginalHistory() {
    const local = readTrackedHistory();
    setLocalHealth(local.status);
    if (local.status !== "incomplete" || typeof local.original !== "string") return;
    const url = URL.createObjectURL(new Blob([local.original], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "scorecaster-local-history-original.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function settleBet(id, result, closingOnly = false) {
    if (busy || loading || !["cloud", "local"].includes(storageMode)) return;
    const closing = parseClosingOdds(closingDrafts[id]);
    if (!closing.valid) {
      setError(tr({ fi: "Päätöskertoimen pitää olla suurempi kuin 1,00 tai kenttä jätetään tyhjäksi.", en: "Closing odds must be greater than 1.00 or left empty.", es: "La cuota de cierre debe ser superior a 1,00 o quedar vacía." }));
      return;
    }
    if (storageMode === "local") {
      try { settleTrackedBet(id, result, { closingOdds: closing.value ?? "" }); setBets(getSafeLocalBets()); setError(""); setMessage(tr({ fi: "Tallennettu tähän selaimeen.", en: "Saved in this browser.", es: "Guardado en este navegador." })); }
      catch { localStorageError(); }
      return;
    }
    const previous = bets.find(bet => bet.id === id);
    const status = closingOnly && previous?.cloudStatus ? previous.cloudStatus : result === "win" ? "won" : result === "loss" ? "lost" : result === "push" ? "push" : "open";
    setBusy(id); setMessage(""); setError("");
    try {
      const response = await fetch("/api/cloud/bets", {
        method: "PATCH", signal: AbortSignal.timeout(30000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status, result: status, closingOdds: closing.value })
      });
      const payload = await payloadOf(response);
      if (!response.ok || !payload.ok) throw new Error(payload.error || "Paper pick could not be updated");
      setMessage(tr({ fi: "Paperikohde päivitettiin käyttäjätilille.", en: "The paper pick was updated in your account.", es: "El pronóstico se actualizó en tu cuenta." }));
      await loadPortfolio({ silent: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Paper pick could not be updated");
    } finally { setBusy(""); }
  }

  async function removeBet(id) {
    if (busy || loading || !["cloud", "local"].includes(storageMode)) return;
    if (!window.confirm(tr({ fi: "Poistetaanko tämä paperikohde historiasta? Poisto vaikuttaa myös tunnuslukuihin.", en: "Remove this paper pick from history? Deletion also affects metrics.", es: "¿Eliminar este pronóstico simulado del historial? La eliminación también afecta las métricas." }))) return;
    if (storageMode === "local") {
      try { deleteTrackedBet(id); const localBets = getSafeLocalBets(); setBets(localBets); setLocalCount(localBets.length); } catch { localStorageError(); }
      return;
    }
    setBusy(id); setMessage(""); setError("");
    try {
      const response = await fetch("/api/cloud/bets", { method: "DELETE", signal: AbortSignal.timeout(30000), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [id] }) });
      const payload = await payloadOf(response);
      if (!response.ok || !payload.ok) throw new Error(payload.error || "Paper pick could not be deleted");
      setBets((current) => current.filter((bet) => bet.id !== id));
      setMessage(tr({ fi: "Paperikohde poistettiin käyttäjätililtä.", en: "The paper pick was removed from your account.", es: "El pronóstico se eliminó de tu cuenta." }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Paper pick could not be deleted");
    } finally { setBusy(""); }
  }

  function clearAll() {
    if (storageMode !== "local" || loading || busy) return;
    const local = readTrackedHistory();
    if (local.status !== "ready") { localStorageError(); return; }
    if (!window.confirm(tr({ fi: "Poistetaanko koko paikallinen paperihistoria? Tätä ei voi perua.", en: "Delete the entire local paper history? This cannot be undone.", es: "¿Eliminar todo el historial local? No se puede deshacer." }))) return;
    try { clearTrackedBets(local.original); setBets([]); setLocalCount(0); setClosingDrafts({}); } catch { localStorageError(); }
  }

  function changeClosingOdds(id, value) {
    setClosingDrafts((current) => ({ ...current, [id]: value }));

  }

  async function checkResults() {
    if (storageMode !== "cloud") return;
    setBusy("settle-all"); setMessage(""); setError("");
    try {
      const response = await fetch("/api/cloud/bets/settle", { method: "POST", signal: AbortSignal.timeout(55000) });
      const payload = await payloadOf(response);
      const report = readPaperScoreCheck(response.status, payload);
      if (!report) throw new Error(payload.error || "Result check failed");
      const { checked, settled, pending, liigaPending, updateFailures, notUpdated, providerPaused, otherWarnings } = report;
      const feedback = [tr({
        fi: `Tarkistettiin ${checked}, ratkaistiin ${settled} ja ${pending} jäi tässä tarkistuksessa ratkaisematta.`,
        en: `Checked ${checked}; settled ${settled}; did not settle ${pending} in this check.`,
        es: `Se comprobaron ${checked}; se resolvieron ${settled} y quedaron ${pending} sin resolver en esta revisión.`
      })];
      if (liigaPending) feedback.push(tr({
        fi: "Liiga-valinnat jäivät avoimiksi: pelkkä lopputulos ei riitä, jos ei tiedetä, tarkoittiko valinta varsinaista peliaikaa vai myös jatkoaikaa.",
        en: "Liiga picks remain open: the final score alone is not enough when the pick may cover regulation time or include overtime.",
        es: "Los pronósticos de Liiga siguen abiertos: el resultado final no basta si no se sabe si la selección incluye la prórroga."
      }));
      if (updateFailures) feedback.push(tr({
        fi: `Tulosta ei saatu tallennettua ${updateFailures} valinnalle.`,
        en: `Could not save the result for ${updateFailures} picks.`,
        es: `No se pudo guardar el resultado de ${updateFailures} pronósticos.`
      }));
      if (notUpdated) feedback.push(tr({
        fi: `Tallennus ohitettiin ${notUpdated} valinnalta, koska tiedot muuttuivat tai valinta poistettiin tarkistuksen aikana.`,
        en: `Skipped saving ${notUpdated} picks because they changed or were deleted during the check.`,
        es: `No se guardaron ${notUpdated} pronósticos porque cambiaron o se eliminaron durante la revisión.`
      }));
      if (providerPaused) feedback.push(tr({
        fi: "Tuloslähde ei ollut käytettävissä kaikille sarjoille. Tarkistamatta jääneitä valintoja ei ratkaistu.",
        en: "The score source was unavailable for some leagues. Unchecked picks were not settled.",
        es: "La fuente de resultados no estuvo disponible para algunas ligas. Los pronósticos no comprobados siguen sin resolver."
      }));
      if (otherWarnings) feedback.push(tr({
        fi: `Muita tuloslähteen varoituksia: ${otherWarnings}.`,
        en: `Other score source warnings: ${otherWarnings}.`,
        es: `Otros avisos de la fuente de resultados: ${otherWarnings}.`
      }));
      setMessage(feedback.join(" "));
      await loadPortfolio({ silent: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Result check failed");
    } finally { setBusy(""); }
  }

  async function syncLocalHistory() {
    if (storageMode !== "cloud" || loading || busy) return;
    const local = readTrackedHistory();
    setLocalHealth(local.status);
    setLocalCount(local.bets.length);
    const localBets = local.bets.map(normalizeLocalBet);
    if (local.status !== "ready" || !localBets.length) return;
    setBusy("sync-local"); setMessage(""); setError("");
    try {
      const response = await fetch("/api/cloud/bets", {
        method: "POST", signal: AbortSignal.timeout(55000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bets: localBets.map((bet) => ({ ...bet, source: "local-tracking-migration-v1" })) })
      });
      const payload = await payloadOf(response);
      if (!response.ok || !payload.ok) throw new Error(payload.error || "Local history could not be synced");
      setMessage(tr({
        fi: `Pilveen lisättiin ${payload.synced || 0} kohdetta. Ennallaan säilyi ${payload.skipped || 0} jo tallennettua kohdetta.`,
        en: `Added ${payload.synced || 0} picks to the cloud. Kept ${payload.skipped || 0} existing picks unchanged.`,
        es: `Se añadieron ${payload.synced || 0} pronósticos. No se cambiaron ${payload.skipped || 0} ya guardados.`
      }));
      await loadPortfolio({ silent: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Local history could not be synced");
    } finally { setBusy(""); }
  }

  const visibleBets = showingOffline ? offlineBets : bets;
  const stats = calculateTrackingStats(visibleBets);
  const filteredBets = useMemo(() => visibleBets.filter((bet) => {
    if (filter === "all") return true;
    if (filter === "open") return bet.result === "pending";
    if (filter === "settled") return bet.result !== "pending";
    if (filter === "wins") return bet.result === "win";
    if (filter === "losses") return bet.result === "loss";
    if (filter === "pushes") return bet.result === "push";
    return true;
  }).sort((a, b) => {
    const delta = new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    return sortOrder === "newest" ? delta : -delta;
  }), [visibleBets, filter, sortOrder]);

  const historyAvailable = storageMode === "cloud" || storageMode === "local" || showingOffline;
  const localProtected = localHealth === "incomplete" || localHealth === "unavailable";
  const settled = stats.wins + stats.losses + stats.pushes;
  const storageLabel = showingOffline ? tr({ fi: "tämä selain (vain luku)", en: "this browser (read-only)", es: "este navegador (solo lectura)" }) : storageMode === "cloud" ? tr({ fi: "suojattu käyttäjätili", en: "protected user account", es: "cuenta protegida" }) : storageMode === "local" ? tr({ fi: "tämä selain", en: "this browser", es: "este navegador" }) : storageMode === "local-protected" ? tr({ fi: "paikallinen historia suojattu", en: "local history protected", es: "historial local protegido" }) : storageMode === "unavailable" ? tr({ fi: "yhteysvirhe", en: "connection error", es: "error de conexión" }) : tr({ fi: "tarkistetaan", en: "checking", es: "comprobando" });
  const heroAside = historyAvailable ? <div className="grid grid-cols-2 gap-2"><MetricTile compact label={tr({ fi: "Avoinna", en: "Open", es: "Abiertos" })} value={stats.openBets} tone="yellow" /><MetricTile compact label={tr({ fi: "Ratkaistu", en: "Settled", es: "Resueltos" })} value={settled} tone="blue" /><MetricTile compact label="ROI" value={formatPercent(stats.roi)} tone={stats.roi >= 0 ? "green" : "red"} /><MetricTile compact label="CLV" value={formatPercent(stats.averageCLV)} tone={stats.averageCLV >= 0 ? "green" : "red"} /></div> : null;

  return (
    <div className="space-y-7">
      <PageHero eyebrow={tr({ fi: "Paperisalkku", en: "Paper portfolio", es: "Cartera simulada" })} title={tr({ fi: "Avoimet päätökset, tulokset ja oppiminen yhdessä", en: "Open decisions, results and learning in one place", es: "Decisiones abiertas, resultados y aprendizaje juntos" })} description={tr({ fi: "Seuraa tilillesi tallennettuja paperikohteita, tarkista tulokset ja lisää päätöskerroin CLV-laskentaan. Tämä sivu ei aseta oikean rahan vetoja.", en: "Track account-backed paper picks, check outcomes and add closing odds for CLV. This page never places real-money bets.", es: "Sigue pronósticos guardados, comprueba resultados y añade la cuota de cierre. Nunca apuesta dinero real." })} actions={<><Link href="/events" className="sc-button-primary">{tr({ fi: "Avaa varmennetut ottelut", en: "Open verified events", es: "Abrir eventos verificados" })}</Link><Link href="/analytics" className="sc-button-secondary">{tr({ fi: "Avaa analytiikka", en: "Open analytics", es: "Abrir analítica" })}</Link><Link href="/agent" className="sc-button-ghost">{tr({ fi: "Avaa AI-agentti", en: "Open AI Agent", es: "Abrir agente IA" })}</Link></>} aside={heroAside} />

      <TrustBar items={[
        { label: tr({ fi: "Tallennus", en: "Storage", es: "Almacenamiento" }), value: storageLabel, tone: storageMode === "cloud" ? "good" : "info" },
        { label: tr({ fi: "Kohteita", en: "Picks", es: "Pronósticos" }), value: historyAvailable ? stats.totalBets : "—" },
        { label: tr({ fi: "Osumaprosentti", en: "Win rate", es: "Acierto" }), value: historyAvailable ? formatPercent(stats.winRate) : "—", tone: "warning" },
        { label: tr({ fi: "Tuoteraja", en: "Product boundary", es: "Límite" }), value: tr({ fi: "vain paperiseuranta", en: "paper only", es: "solo simulado" }) }
      ]} />

      {storageMode === "local" ? <div className="rounded-2xl border border-amber-300/25 bg-amber-300/10 p-4 text-sm leading-6 text-[var(--sc-text)]">{tr({ fi: "Näytetään tämän laitteen paikallinen historia. Kirjaudu, jotta käyttäjätilin kohteet näkyvät kaikilla laitteilla.", en: "Showing this device's local history. Sign in to access account-backed picks on every device.", es: "Se muestra el historial local. Inicia sesión para acceder a los pronósticos de tu cuenta." })} <Link href={loginHref("/tracking")} className="font-black underline">{tr({ fi: "Kirjaudu", en: "Sign in", es: "Iniciar sesión" })}</Link></div> : null}
      {localProtected ? <section role="status" className="rounded-2xl border border-amber-300/25 bg-amber-300/10 p-4 text-sm leading-6 text-[var(--sc-text)]">
        <p>{localHealth === "incomplete" ? tr({
          fi: "Selaimen paperihistoriaa ei voitu lukea kokonaan. Alkuperäistä tallennetta ei muutettu, eikä puutteellista historiaa lasketa tunnuslukuihin tai siirretä pilveen.",
          en: "The browser’s paper history could not be read in full. The original was not changed; incomplete history is excluded from metrics and cloud sync.",
          es: "No se pudo leer todo el historial local. No se modificó el original ni se usa el historial incompleto en métricas o sincronización."
        }) : tr({
          fi: "Selaimen tallennustila ei ole käytettävissä. Paikallista historiaa ei muutettu.",
          en: "Browser storage is unavailable. Local history was not changed.",
          es: "El almacenamiento del navegador no está disponible. El historial local no se ha modificado."
        })}</p>
        {localHealth === "incomplete" ? <button type="button" onClick={downloadOriginalHistory} className="sc-button-secondary mt-3">{tr({
          fi: "Lataa alkuperäinen selaintallenne", en: "Download original browser history", es: "Descargar el historial local original"
        })}</button> : null}
      </section> : null}
      {storageMode === "cloud" && localHealth === "ready" && localCount > 0 ? <div className="flex flex-col gap-3 rounded-2xl border border-sky-300/25 bg-sky-300/10 p-4 text-sm text-[var(--sc-text)] sm:flex-row sm:items-center sm:justify-between"><span>{tr({ fi: `Tällä laitteella on lisäksi ${localCount} paikallista kohdetta.`, en: `This device also has ${localCount} local picks.`, es: `Este dispositivo también tiene ${localCount} pronósticos locales.` })}</span><button type="button" onClick={() => void syncLocalHistory()} disabled={busy !== ""} className="sc-button-secondary shrink-0 disabled:opacity-50">{busy === "sync-local" ? tr({ fi: "Siirretään…", en: "Syncing…", es: "Sincronizando…" }) : tr({ fi: "Siirrä pilveen", en: "Sync to cloud", es: "Sincronizar" })}</button></div> : null}
      <button type="button" onClick={() => void loadPortfolio()} disabled={loading || busy !== ""} className="sc-button-secondary disabled:opacity-50">{loading ? tr({ fi: "Ladataan historiaa…", en: "Loading history…", es: "Cargando historial…" }) : tr({ fi: "Päivitä historia", en: "Refresh history", es: "Actualizar historial" })}</button>
      {storageMode === "unavailable" && !showingOffline && localHealth === "ready" && localCount > 0 ? (
        <button type="button" onClick={openOfflineHistory} disabled={loading || !!busy} className="sc-button-secondary">
          {tr({ fi: "Avaa tämän selaimen historia", en: "Open this browser’s history", es: "Abrir el historial de este navegador" })}
        </button>
      ) : null}
      {showingOffline ? <section role="status" className="rounded-2xl border border-sky-300/25 bg-sky-300/10 p-4 text-sm leading-6 text-[var(--sc-text)]">
        <p>{tr({
          fi: "Näytetään vain tämän selaimen paperimerkinnät. Ne eivät ole tilisi historiaa, eikä niitä voi muokata tai siirtää pilveen tässä näkymässä.",
          en: "Only this browser’s paper picks are shown. They are not your account history and cannot be edited or synced in this view.",
          es: "Solo se muestran los pronósticos de este navegador. No son el historial de tu cuenta y no se pueden editar ni sincronizar aquí."
        })}</p>
        <button type="button" onClick={() => setOfflineBets(null)} className="sc-button-secondary mt-3">{tr({
          fi: "Sulje selaimen historia", en: "Close browser history", es: "Cerrar el historial del navegador"
        })}</button>
      </section> : null}
      {error ? <div role="alert" className="rounded-2xl border border-rose-300/25 bg-rose-300/10 p-4 text-sm text-[var(--sc-text)]">{error}</div> : null}
      {message ? <div aria-live="polite" className="rounded-2xl border border-emerald-300/25 bg-emerald-300/10 p-4 text-sm text-[var(--sc-text)]">{message}</div> : null}

      {historyAvailable ? (<section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricTile label={tr({ fi: "Paperitulos", en: "Paper result", es: "Resultado simulado" })} value={money(stats.totalProfit)} tone={stats.totalProfit >= 0 ? "green" : "red"} />
        <MetricTile label="ROI" value={formatPercent(stats.roi)} tone={stats.roi >= 0 ? "green" : "red"} />
        <MetricTile label={tr({ fi: "Keskimääräinen CLV", en: "Average CLV", es: "CLV medio" })} value={formatPercent(stats.averageCLV)} tone={stats.averageCLV >= 0 ? "green" : "red"} />
        <MetricTile label={tr({ fi: "Osumaprosentti", en: "Win rate", es: "Porcentaje de acierto" })} value={formatPercent(stats.winRate)} tone="blue" />
      </section>) : null}

      {storageMode === "cloud" && monitor ? <section className="rounded-2xl border border-[var(--sc-border)] bg-white/[0.035] p-4 text-sm leading-6 text-[var(--sc-text-secondary)]"><strong className="text-[var(--sc-text)]">{tr({ fi: "Automaattinen tulosseuranta", en: "Automatic result monitoring", es: "Seguimiento automático" })}: </strong>{monitor.monitorActive ? tr({ fi: "aktiivinen", en: "active", es: "activo" }) : tr({ fi: "ei aktiivinen", en: "not active", es: "inactivo" })}. {tr({ fi: "Viimeisin ajo", en: "Latest run", es: "Última ejecución" })}: {monitor.state?.last_completed_at ? new Date(monitor.state.last_completed_at).toLocaleString(locale) : "–"}. {tr({ fi: "Seuranta ei aseta vetoja eikä keksi puuttuvaa tulosta.", en: "Monitoring never places bets or invents missing results.", es: "El seguimiento no apuesta ni inventa resultados." })}</section> : null}

      {historyAvailable ? (<details className="rounded-3xl border border-[var(--sc-border)] bg-white/[0.035] p-5"><summary className="cursor-pointer font-black text-[var(--sc-text)]">{tr({ fi: "Näytä edistyneet mittarit", en: "Show advanced metrics", es: "Mostrar métricas avanzadas" })}</summary><div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><MetricTile label={tr({ fi: "Keskimääräinen edge", en: "Average edge", es: "Ventaja media" })} value={formatPercent(stats.averageEdge)} tone="green" /><MetricTile label={tr({ fi: "Keskimääräinen EV", en: "Average EV", es: "EV medio" })} value={formatPercent(stats.averageEV)} tone="blue" /><MetricTile label={tr({ fi: "Keskimääräinen kerroin", en: "Average odds", es: "Cuota media" })} value={stats.averageOdds.toFixed(2)} /><MetricTile label={tr({ fi: "Nykyinen putki", en: "Current streak", es: "Racha actual" })} value={stats.currentStreak} tone="purple" /><MetricTile label={tr({ fi: "Voitot", en: "Wins", es: "Victorias" })} value={stats.wins} tone="green" /><MetricTile label={tr({ fi: "Tappiot", en: "Losses", es: "Derrotas" })} value={stats.losses} tone="red" /><MetricTile label={tr({ fi: "Palautukset", en: "Pushes", es: "Nulos" })} value={stats.pushes} tone="blue" /><MetricTile label={tr({ fi: "Avoimet", en: "Open", es: "Abiertos" })} value={stats.openBets} tone="yellow" /></div></details>) : null}

      <section>
        <SectionHeader eyebrow={tr({ fi: "Salkun sisältö", en: "Portfolio contents", es: "Contenido de cartera" })} title={tr({ fi: "Paperikohteet", en: "Paper picks", es: "Pronósticos simulados" })} description={tr({ fi: "Lopputulos ja päätöskerroin päivittävät paperituloksen sekä CLV:n.", en: "Outcome and closing odds update paper profit and CLV.", es: "El resultado y la cuota de cierre actualizan beneficio y CLV." })} action={storageMode === "cloud" ? <div className="flex flex-wrap gap-2"><button type="button" onClick={() => void checkResults()} disabled={busy !== "" || stats.openBets === 0} className="sc-button-secondary disabled:opacity-40">{busy === "settle-all" ? tr({ fi: "Tarkistetaan…", en: "Checking…", es: "Comprobando…" }) : tr({ fi: "Tarkista avoimien tulokset", en: "Check open results", es: "Comprobar resultados" })}</button><button type="button" onClick={() => void loadPortfolio()} disabled={busy !== "" || loading} className="sc-button-ghost disabled:opacity-40">{tr({ fi: "Päivitä", en: "Refresh", es: "Actualizar" })}</button></div> : storageMode === "local" && bets.length ? <button type="button" onClick={clearAll} className="rounded-xl border border-rose-300/25 bg-rose-300/10 px-4 py-2 text-sm font-black text-rose-200">{tr({ fi: "Poista paikallinen historia", en: "Delete local history", es: "Eliminar historial local" })}</button> : null} />

        <div className="mb-5 grid gap-3 rounded-3xl border border-[var(--sc-border)] bg-white/[0.035] p-4 md:grid-cols-2">
          <label className="text-sm font-bold text-[var(--sc-text-secondary)]">{tr({ fi: "Näytä", en: "Show", es: "Mostrar" })}<select aria-label={tr({ fi: "Suodata paperikohteita", en: "Filter paper picks", es: "Filtrar pronósticos" })} value={filter} onChange={(event) => setFilter(event.target.value)} className="mt-2 w-full rounded-xl border border-[var(--sc-border)] bg-[var(--sc-surface)] px-4 py-3 text-[var(--sc-text)]"><option value="all">{tr({ fi: "Kaikki kohteet", en: "All picks", es: "Todos" })}</option><option value="open">{tr({ fi: "Avoimet", en: "Open", es: "Abiertos" })}</option><option value="settled">{tr({ fi: "Ratkaistut", en: "Settled", es: "Resueltos" })}</option><option value="wins">{tr({ fi: "Voitot", en: "Wins", es: "Victorias" })}</option><option value="losses">{tr({ fi: "Tappiot", en: "Losses", es: "Derrotas" })}</option><option value="pushes">{tr({ fi: "Palautukset", en: "Pushes", es: "Nulos" })}</option></select></label>
          <label className="text-sm font-bold text-[var(--sc-text-secondary)]">{tr({ fi: "Järjestys", en: "Order", es: "Orden" })}<select aria-label={tr({ fi: "Järjestä paperikohteet", en: "Sort paper picks", es: "Ordenar pronósticos" })} value={sortOrder} onChange={(event) => setSortOrder(event.target.value)} className="mt-2 w-full rounded-xl border border-[var(--sc-border)] bg-[var(--sc-surface)] px-4 py-3 text-[var(--sc-text)]"><option value="newest">{tr({ fi: "Uusin ensin", en: "Newest first", es: "Más recientes primero" })}</option><option value="oldest">{tr({ fi: "Vanhin ensin", en: "Oldest first", es: "Más antiguos primero" })}</option></select></label>
        </div>

        {loading ? <div className="h-48 animate-pulse rounded-3xl border border-[var(--sc-border)] bg-white/[0.035]" /> : !historyAvailable ? null : filteredBets.length === 0 ? <EmptyState title={tr({ fi: "Tällä suodattimella ei ole kohteita", en: "No picks match this filter", es: "No hay pronósticos con este filtro" })} description={tr({ fi: "Avaa varmennettu ottelu, valitse kohde ja tallenna se paperiseurantaan.", en: "Open a verified event, choose a selection and save it to paper tracking.", es: "Abre un evento verificado, elige una selección y guárdala." })} actionHref="/events" actionLabel={tr({ fi: "Avaa ottelut", en: "Open events", es: "Abrir eventos" })} /> : (
          <div className="space-y-4">
            {filteredBets.map((bet) => {
              const profit = calculateProfitLoss({ stake: bet.stake, odds: bet.odds, result: bet.result });
              const closingOdds = Number(String(bet.closingOdds ?? "").replace(",", "."));
              const hasClosing = Number.isFinite(closingOdds) && closingOdds > 1;
              const clv = hasClosing ? calculateCLV({ odds: bet.odds, closingOdds }) : null;
              const itemBusy = busy !== "" || loading || storageMode === "unavailable";
              return <article key={bet.id} className="rounded-3xl border border-[var(--sc-border)] bg-white/[0.035] p-5 shadow-xl">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className={`rounded-full border px-3 py-1 text-xs font-black ${resultStyle(bet.result)}`}>{resultLabel(bet.result)}</span><span className="text-xs text-[var(--sc-muted)]">{bet.createdAt ? new Date(bet.createdAt).toLocaleString(locale) : tr({ fi: "Päivämäärä puuttuu", en: "Date missing", es: "Falta la fecha" })}</span></div><h2 className="mt-3 text-xl font-black tracking-tight text-[var(--sc-text)] md:text-2xl">{bet.match}</h2><div className="mt-2 text-[var(--sc-text-secondary)]"><strong>{bet.selection}</strong> @ {bet.odds}</div></div><MetricTile label={t("term.paperStake")} value={money(bet.stake)} tone="purple" /></div>
                <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-5"><MetricTile label={t("term.edge")} value={formatPercent(bet.edge)} tone="green" /><MetricTile label={t("term.ev")} value={formatPercent(bet.ev)} tone="blue" />{showingOffline ? <MetricTile label={tr({ fi: "Päätöskerroin", en: "Closing odds", es: "Cuota de cierre" })} value={hasClosing ? closingOdds : "—"} /> : <label className="rounded-2xl border border-[var(--sc-border)] bg-black/20 p-4 text-xs font-bold uppercase tracking-[0.12em] text-[var(--sc-muted)]">{tr({ fi: "Päätöskerroin", en: "Closing odds", es: "Cuota de cierre" })}<input disabled={itemBusy} value={closingDrafts[bet.id] ?? ""} onChange={(event) => changeClosingOdds(bet.id, event.target.value)} placeholder="1.95" inputMode="decimal" className="mt-3 w-full rounded-xl border border-[var(--sc-border)] bg-[var(--sc-surface)] px-3 py-2 text-base font-black normal-case tracking-normal text-[var(--sc-text)]" /><button type="button" onClick={() => void settleBet(bet.id, bet.result, true)} disabled={itemBusy || String(closingDrafts[bet.id] ?? "") === String(bet.closingOdds ?? "")} className="mt-3 text-xs font-bold normal-case tracking-normal text-[var(--sc-brand)] underline disabled:opacity-40">{tr({ fi: "Tallenna kerroin", en: "Save closing odds", es: "Guardar cuota de cierre" })}</button></label>}<MetricTile label="CLV" value={clv === null ? "—" : formatPercent(clv)} tone={clv === null ? "default" : clv >= 0 ? "green" : "red"} /><MetricTile label={t("home.paperResult")} value={money(profit)} tone={profit >= 0 ? "green" : "red"} /></div>
                {bet.riskWarnings?.length ? <details className="mt-5 rounded-2xl border border-amber-300/20 bg-amber-300/10 p-4"><summary className="cursor-pointer font-bold text-amber-200">{tr({ fi: "Näytä riskivaroitukset", en: "Show risk warnings", es: "Mostrar avisos de riesgo" })}</summary><ul className="mt-3 space-y-1 text-sm text-[var(--sc-text-secondary)]">{bet.riskWarnings.map((warning) => <li key={warning}>• {warning}</li>)}</ul></details> : null}
                <MatchStoryCard bet={bet} tr={tr} locale={locale} />
                {!showingOffline ? <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap">{bet.result === "pending" ? <><button type="button" disabled={itemBusy} onClick={() => void settleBet(bet.id, "win")} className="sc-button-primary disabled:opacity-50">{tr({ fi: "Merkitse voitoksi", en: "Mark as win", es: "Marcar victoria" })}</button><button type="button" disabled={itemBusy} onClick={() => void settleBet(bet.id, "loss")} className="rounded-xl border border-rose-300/30 bg-rose-300/10 px-4 py-3 text-sm font-black text-[var(--sc-text)] disabled:opacity-50">{tr({ fi: "Merkitse tappioksi", en: "Mark as loss", es: "Marcar derrota" })}</button><button type="button" disabled={itemBusy} onClick={() => void settleBet(bet.id, "push")} className="rounded-xl border border-amber-300/30 bg-amber-300/10 px-4 py-3 text-sm font-black text-[var(--sc-text)] disabled:opacity-50">{tr({ fi: "Merkitse palautukseksi", en: "Mark as push", es: "Marcar nulo" })}</button></> : <button type="button" disabled={itemBusy} onClick={() => void settleBet(bet.id, "pending")} className="sc-button-secondary disabled:opacity-50">{tr({ fi: "Avaa uudelleen", en: "Reopen", es: "Reabrir" })}</button>}<button type="button" disabled={itemBusy} onClick={() => void removeBet(bet.id)} className="sc-button-ghost disabled:opacity-50">{itemBusy ? tr({ fi: "Odota…", en: "Please wait…", es: "Espera…" }) : t("common.delete")}</button></div> : null}
              </article>;
            })}
          </div>
        )}
      </section>
    </div>
  );
}
