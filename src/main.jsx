import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserProvider, Contract, ContractFactory, ZeroHash } from "ethers";
import anchorArtifact from "./blockchain/BlockLedgerAnchor.json";
import "./style.css";

const SEPOLIA_CHAIN_ID = 11155111n;
const SEPOLIA_EXPLORER = "https://sepolia.etherscan.io";
const money = n => new Intl.NumberFormat("ko-KR").format(Number(n || 0)) + "원";
const coins = n => new Intl.NumberFormat("ko-KR").format(Number(n || 0)) + " BLC";
const short = h => h ? `${h.slice(0, 15)}…${h.slice(-8)}` : "GENESIS";
const transactionLabel = type => ({
  income: "수입",
  expense: "지출",
  split: "분할 설정"
}[type] || type);
const transactionAmount = transaction => transaction.type === "split"
  ? "분할 기록"
  : `${transaction.type === "income" ? "+" : "−"}${money(transaction.amount)}`;

function Icon({ name, size = 18 }) {
  const paths = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
    wallet: <><rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 8h18M16 14h2"/></>,
    arrow: <><path d="M7 17 17 7M7 7h10v10"/></>,
    plus: <><path d="M12 5v14M5 12h14"/></>,
    search: <><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></>,
    shield: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/></>,
    box: <><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="M3 8v9l9 5 9-5V8M12 13v9"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    menu: <><path d="M4 6h16M4 12h16M4 18h16"/></>,
    users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></>
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function App() {
  const [transactions, setTransactions] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [pendingTransactions, setPendingTransactions] = useState([]);
  const [sharedExpenses, setSharedExpenses] = useState([]);
  const [eligibleExpenses, setEligibleExpenses] = useState([]);
  const [summary, setSummary] = useState({ income: 0, expense: 0, total: 0, coinBalance: 0 });
  const [settings, setSettings] = useState(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [health, setHealth] = useState(false);
  const [verify, setVerify] = useState(null);
  const [activePage, setActivePage] = useState("dashboard");
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [modal, setModal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ title: "", category: "식비", type: "expense", amount: "", memo: "" });
  const [sharedForm, setSharedForm] = useState({
    originalTransactionId: "",
    participants: [{ name: "", shareAmount: "" }]
  });
  const [settlementAmounts, setSettlementAmounts] = useState({});
  const [assetModal, setAssetModal] = useState(false);
  const [assetForm, setAssetForm] = useState("");
  const [toast, setToast] = useState("");
  const [walletAddress, setWalletAddress] = useState("");
  const [anchorContractAddress, setAnchorContractAddress] = useState(
    () => window.localStorage.getItem("blockledger.sepoliaAnchorContract") || ""
  );
  const [anchorLastHash, setAnchorLastHash] = useState(ZeroHash);
  const [onchainAnchors, setOnchainAnchors] = useState({});
  const [anchorError, setAnchorError] = useState("");
  const [anchoringBlockId, setAnchoringBlockId] = useState(null);

  async function api(url, options) {
    const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "요청에 실패했습니다.");
    return data;
  }
  async function load() {
    try {
      const [tx, sum, h, savedSettings, splits, availableExpenses, chainBlocks, pending] = await Promise.all([
        api(`/api/transactions?type=${filter === "all" ? "" : filter}&q=${encodeURIComponent(query)}`),
        api("/api/summary"), api("/api/health"), api("/api/settings"),
        api("/api/shared-expenses"),
        api("/api/transactions?type=expense&unshared=1"),
        api("/api/blocks"),
        api("/api/pending-transactions")
      ]);
      setTransactions(tx); setSummary(sum); setHealth(h.ok); setSettings(savedSettings);
      setSharedExpenses(splits); setEligibleExpenses(availableExpenses);
      setBlocks(chainBlocks); setPendingTransactions(pending);
    } catch (e) { setHealth(false); notify("서버 연결을 확인해주세요."); }
    finally { setSettingsLoaded(true); }
  }
  useEffect(() => { load(); }, [filter]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [query]);
  function notify(s) { setToast(s); setTimeout(() => setToast(""), 2600); }

  async function getSepoliaSigner() {
    if (!window.ethereum?.request) {
      throw new Error("MetaMask를 설치한 브라우저에서 다시 시도해주세요.");
    }
    let provider = new BrowserProvider(window.ethereum);
    await provider.send("eth_requestAccounts", []);
    let network = await provider.getNetwork();
    if (network.chainId !== SEPOLIA_CHAIN_ID) {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0xaa36a7" }]
      });
      provider = new BrowserProvider(window.ethereum);
      network = await provider.getNetwork();
    }
    if (network.chainId !== SEPOLIA_CHAIN_ID) {
      throw new Error("MetaMask 네트워크를 Sepolia로 전환해주세요.");
    }
    const signer = await provider.getSigner();
    const address = await signer.getAddress();
    setWalletAddress(address);
    return { provider, signer, address };
  }

  async function refreshOnchainAnchors(provider, contractAddress) {
    if (!contractAddress || !blocks.length) {
      setAnchorLastHash(ZeroHash);
      setOnchainAnchors({});
      return;
    }
    const network = await provider.getNetwork();
    if (network.chainId !== SEPOLIA_CHAIN_ID) {
      throw new Error("온체인 조회를 하려면 MetaMask를 Sepolia로 전환해주세요.");
    }
    const contract = new Contract(contractAddress, anchorArtifact.abi, provider);
    const [lastHash, records] = await Promise.all([
      contract.lastAppHash(),
      Promise.all(blocks.map(async block => {
        const record = await contract.getAnchor(`0x${block.block_hash}`);
        return record[0]
          ? [block.block_hash.toLowerCase(), {
            index: record[1].toString(),
            anchoredBy: record[4]
          }]
          : null;
      }))
    ]);
    setAnchorLastHash(lastHash);
    setOnchainAnchors(Object.fromEntries(records.filter(Boolean)));
    setAnchorError("");
  }

  async function connectWallet() {
    setBusy(true);
    try {
      const { provider, address } = await getSepoliaSigner();
      if (anchorContractAddress) {
        await refreshOnchainAnchors(provider, anchorContractAddress);
      }
      notify(`Sepolia 연결 완료 · ${address.slice(0, 6)}…${address.slice(-4)}`);
    } catch (e) {
      setAnchorError(e.message);
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function deployAnchorContract() {
    if (anchorContractAddress &&
        !window.confirm("새 계약을 배포하면 이 브라우저의 연결 주소가 바뀝니다. 기존 계약과 온체인 기록은 유지됩니다. 계속할까요?")) {
      return;
    }
    setBusy(true);
    try {
      const { signer, provider } = await getSepoliaSigner();
      const factory = new ContractFactory(
        anchorArtifact.abi,
        anchorArtifact.bytecode,
        signer
      );
      const contract = await factory.deploy();
      await contract.waitForDeployment();
      const address = await contract.getAddress();
      window.localStorage.setItem("blockledger.sepoliaAnchorContract", address);
      setAnchorContractAddress(address);
      setAnchorLastHash(ZeroHash);
      setOnchainAnchors({});
      setAnchorError("");
      await refreshOnchainAnchors(provider, address);
      notify(`앵커 계약을 Sepolia에 배포했습니다 · ${address.slice(0, 8)}…`);
    } catch (e) {
      setAnchorError(e.message);
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function anchorBlockOnchain(block) {
    setBusy(true);
    setAnchoringBlockId(block.id);
    try {
      const hashKey = block.block_hash.toLowerCase();
      if (onchainAnchors[hashKey]) {
        throw new Error("이 블록은 이미 Sepolia에 기록되어 있습니다.");
      }
      if (!block.transactions.length ||
          block.transactions.length > 0xffffffff) {
        throw new Error("온체인에 기록할 거래 건수가 올바르지 않습니다.");
      }
      if (block.previous_hash.toLowerCase() !== anchorLastHash.slice(2).toLowerCase()) {
        throw new Error("앱 블록 순서와 Sepolia 앵커 순서가 일치하지 않습니다.");
      }
      const { signer, provider, address } = await getSepoliaSigner();
      if (!anchorContractAddress) {
        throw new Error("먼저 Sepolia 앵커 계약을 배포해주세요.");
      }
      const contract = new Contract(anchorContractAddress, anchorArtifact.abi, signer);
      const tx = await contract.anchorBlock(
        `0x${block.block_hash}`,
        `0x${block.previous_hash}`,
        block.transactions.length
      );
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) {
        throw new Error("Sepolia 트랜잭션이 확정되지 않았습니다.");
      }
      const anchor = await contract.getAnchor(`0x${block.block_hash}`);
      if (!anchor[0] ||
          anchor[2].toLowerCase() !== `0x${block.previous_hash}`.toLowerCase() ||
          Number(anchor[3]) !== block.transactions.length ||
          anchor[4].toLowerCase() !== address.toLowerCase()) {
        throw new Error("Sepolia 앵커 내용을 확인하지 못했습니다.");
      }
      setAnchorLastHash(`0x${block.block_hash}`);
      setOnchainAnchors(current => ({
        ...current,
        [hashKey]: { index: anchor[1].toString(), anchoredBy: anchor[4] }
      }));
      try {
        await api(`/api/blocks/${block.id}/anchor`, {
          method: "POST",
          body: JSON.stringify({
            transactionHash: receipt.hash,
            walletAddress: address,
            anchorIndex: anchor[1].toString()
          })
        });
        await load();
        notify(`블록 #${block.id}의 해시를 Sepolia에 기록했습니다.`);
      } catch (e) {
        notify(`Sepolia 기록은 완료됐지만 앱 저장에 실패했습니다: ${e.message}`);
      }
    } catch (e) {
      setAnchorError(e.message);
      notify(e.message);
    } finally {
      setAnchoringBlockId(null);
      setBusy(false);
    }
  }

  async function saveAssets(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ openingBalance: Number(assetForm) })
      });
      setSettings(saved);
      setAssetModal(false);
      await load();
      notify("시작 자산을 저장했습니다.");
    } catch (e) { notify(e.message); }
    finally { setBusy(false); }
  }
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await api("/api/transactions", { method: "POST", body: JSON.stringify(form) });
      setModal(false);
      setForm({ title: "", category: "식비", type: "expense", amount: "", memo: "" });
      setVerify(null); await load();
      notify(`거래 #${created.id}을 대기 풀에 추가했습니다. 블록 생성 후 잔액에 반영됩니다.`);
    } catch (e) { notify(e.message); }
    finally { setBusy(false); }
  }
  async function submitSharedExpense(e) {
    e.preventDefault();
    const participants = sharedForm.participants.map(participant => ({
    name: participant.name.trim(),
    shareAmount: Number(participant.shareAmount)
    }));
    setBusy(true);
    try {
    const created = await api("/api/shared-expenses", {
      method: "POST",
      body: JSON.stringify({
        originalTransactionId: Number(sharedForm.originalTransactionId),
        participants
      })
    });
    setSharedForm({ originalTransactionId: "", participants: [{ name: "", shareAmount: "" }] });
    setVerify(null);
    await load();
    notify(`분할 거래 #${created.splitTransaction.id}을 대기 풀에 추가했습니다.`);
    } catch (e) { notify(e.message); }
    finally { setBusy(false); }
  }
  async function recordSettlement(participantId) {
    const amount = Number(settlementAmounts[participantId]);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
    notify("정산 금액을 입력해주세요.");
    return;
    }
    setBusy(true);
    try {
    const created = await api(
      `/api/shared-expenses/participants/${participantId}/settlements`,
      { method: "POST", body: JSON.stringify({ amount }) }
    );
    setSettlementAmounts(values => ({ ...values, [participantId]: "" }));
    setVerify(null);
    await load();
    notify(`정산 거래 #${created.id}을 대기 풀에 추가했습니다. 블록 생성 후 확정됩니다.`);
    } catch (e) { notify(e.message); }
    finally { setBusy(false); }
  }
  async function minePending() {
    if (!pendingTransactions.length) return;
    setBusy(true);
    try {
      const block = await api("/api/mine", { method: "POST", body: JSON.stringify({}) });
      setVerify(null);
      await load();
      const feeMessage = Number(block.gas_fee) > 0
        ? `수수료 -${coins(block.gas_fee)} 소각`
        : "수수료 면제";
      notify(`블록 #${block.id} 생성 · 거래 ${block.transaction_count}건 · 보상 +${coins(block.mining_reward)} · ${feeMessage}`);
    } catch (e) { notify(e.message); }
    finally { setBusy(false); }
  }
  async function verifyChain() {
    setBusy(true);
    try {
      const result = await api("/api/verify");
      setVerify(result);
      notify(result.valid ? "체인 무결성 검증에 성공했습니다." : "변조된 블록이 발견되었습니다.");
    } catch (e) { notify(e.message); }
    finally { setBusy(false); }
  }
  const balance = Number(summary.openingBalance || 0) + Number(summary.income) - Number(summary.expense);
  const selectedSharedExpense = eligibleExpenses.find(
    transaction => Number(transaction.id) === Number(sharedForm.originalTransactionId)
  );
  const sharedShareTotal = sharedForm.participants.reduce(
    (total, participant) => total + (Number(participant.shareAmount) || 0),
    0
  );
  const searchTerm = query.trim().toLocaleLowerCase("ko-KR");
  const visibleBlocks = blocks.filter(block => {
    const typeMatches = filter === "all" ||
      block.transactions.some(transaction => transaction.type === filter);
    const text = [
      block.id,
      block.block_hash,
      ...block.transactions.flatMap(transaction => [
        transaction.title, transaction.category, transaction.memo, transaction.id
      ])
    ].join(" ").toLocaleLowerCase("ko-KR");
    return typeMatches && (!searchTerm || text.includes(searchTerm));
  });
  const visiblePendingTransactions = pendingTransactions.filter(transaction => {
    const typeMatches = filter === "all" || transaction.type === filter;
    const text = `${transaction.id} ${transaction.title} ${transaction.category} ${transaction.memo || ""}`
      .toLocaleLowerCase("ko-KR");
    return typeMatches && (!searchTerm || text.includes(searchTerm));
  });
  const nextAnchorBlock = blocks
    .slice()
    .sort((left, right) => left.id - right.id)
    .find(block => !onchainAnchors[block.block_hash.toLowerCase()]);
  const date = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "short" }).format(new Date());
  const needsAssetSetup = settingsLoaded && settings && !settings.configured;
  const pageInfo = {
    dashboard: ["대시보드", "자산 현황과 최근 거래를 확인하세요."],
    assets: ["자산 관리", "시작 자산과 거래로 계산한 자산 흐름을 관리합니다."],
    explorer: ["블록 탐색기", "거래 블록과 해시 연결 정보를 살펴봅니다."],
    shared: ["공동 지출", "한 번에 결제한 금액을 나누고 이후 정산 내역을 연결합니다."]
  };

  if (!settingsLoaded) return <div className="setup-loading">데이터를 불러오는 중...</div>;

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">B</div><div><b>blockledger</b><small>PERSONAL FINANCE</small></div></div>
      <div className="nav-label">WORKSPACE</div>
      <button type="button" className={`nav ${activePage === "dashboard" ? "active" : ""}`} onClick={() => setActivePage("dashboard")}><Icon name="grid"/> 대시보드</button>
      <button type="button" className={`nav ${activePage === "assets" ? "active" : ""}`} onClick={() => setActivePage("assets")}><Icon name="wallet"/> 자산 관리</button>
      <button type="button" className={`nav ${activePage === "shared" ? "active" : ""}`} onClick={() => setActivePage("shared")}><Icon name="users"/> 공동 지출</button>
      <button type="button" className={`nav ${activePage === "explorer" ? "active" : ""}`} onClick={() => setActivePage("explorer")}><Icon name="box"/> 블록 탐색기</button>
      <button type="button" className="nav" onClick={verifyChain}><Icon name="shield"/> 무결성 검증</button>
      <div className="sidebar-bottom"><div className="avatar">BL</div><div><b>내 계정</b><small>개인 원장</small></div><span className="online"/></div>
    </aside>

    <main className="main">
      <header className="topbar"><div><div className="eyebrow">OVERVIEW / {activePage.toUpperCase()}</div><h1>{pageInfo[activePage][0]}</h1><p>{pageInfo[activePage][1]}</p></div>
        <div className="top-actions"><span className="today"><Icon name="clock" size={15}/>{date}</span><span className={`connection ${health ? "connected" : "disconnected"}`}><i/>{health ? "DB 연결됨" : "서버 연결 확인"}</span><button className="settings-btn" onClick={() => { setAssetForm(String(settings?.openingBalance ?? 0)); setAssetModal(true); }}>자산 설정</button></div>
      </header>

      {activePage === "dashboard" && <>
      <section className="welcome"><div><span className="welcome-tag">PERSONAL LEDGER</span><h2>내 자산을 직접 관리해 보세요</h2><p>거래를 대기 풀에 등록하고 블록을 생성하면 잔액에 반영됩니다.</p></div><div className="welcome-actions"><span>{pendingTransactions.length}건 대기 중</span><button type="button" className="primary-btn" disabled={busy || !pendingTransactions.length} onClick={minePending}>대기 거래 블록 생성</button></div></section>

      <section className="metrics">
        <div className="metric balance-card"><div className="metric-head"><span>총 자산 잔액</span><span className="metric-icon"><Icon name="wallet"/></span></div><strong>{money(balance)}</strong><small>시작 자산 + 누적 수입 - 누적 지출</small><div className="balance-line"><span/></div></div>
        <div className="metric"><div className="metric-head"><span>총 수입</span><span className="metric-icon green"><Icon name="arrow"/></span></div><strong className="green-text">+{money(summary.income)}</strong><small>전체 수입 거래 합계</small><div className="metric-foot">↗ 자산 유입</div></div>
        <div className="metric"><div className="metric-head"><span>총 지출</span><span className="metric-icon orange"><Icon name="arrow"/></span></div><strong>{money(summary.expense)}</strong><small>전체 지출 거래 합계</small><div className="metric-foot muted">↘ 자산 유출</div></div>
        <div className="metric"><div className="metric-head"><span>블록 수</span><span className="metric-icon purple"><Icon name="box"/></span></div><strong>{Number(summary.total).toLocaleString()}<em> blocks</em></strong><small>확정된 블록 수</small><div className="metric-foot purple-text">◈ SHA-256 기반</div></div>
      </section>

      <section className="content-grid">
        <div className="panel transactions-panel">
          <div className="panel-title"><div><h3>최근 거래 내역</h3><p>확정된 거래와 블록 생성 대기 거래를 확인합니다.</p></div><button className="primary-btn" onClick={() => setModal(true)}><Icon name="plus" size={16}/> 거래 추가</button></div>
          <div className="filters"><div className="search"><Icon name="search" size={16}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="거래 내역 검색"/></div><select value={filter} onChange={e => setFilter(e.target.value)}><option value="all">전체 거래</option><option value="income">수입</option><option value="expense">지출</option><option value="split">분할 설정</option></select></div>
          <div className="table-wrap"><table><thead><tr><th>거래 정보</th><th>유형</th><th>날짜</th><th className="right">금액</th></tr></thead><tbody>
            {transactions.map(t => <tr key={t.id}><td><div className="tx-name">{t.title}</div><div className="tx-sub">{t.category} · TX #{String(t.id).padStart(5,"0")}{t.related_transaction_id ? ` · 원거래 #${t.related_transaction_id}` : ""} · {t.status === "pending" ? "대기 중" : `BLOCK #${t.block_id}`}</div></td><td><span className={`type ${t.type}`}>{transactionLabel(t.type)}</span></td><td className="date-cell">{new Date(t.created_at).toLocaleDateString("ko-KR")}</td><td className={`right amount ${t.type}`}>{transactionAmount(t)}</td></tr>)}
            {!transactions.length && <tr><td colSpan="4" className="empty">조건에 맞는 거래가 없습니다.</td></tr>}
          </tbody></table></div>
          <div className="table-bottom"><span>총 {transactions.length}건 표시</span><span>데이터베이스: MySQL</span></div>
        </div>

        <div className="right-column">
          <div className="panel verify-panel"><div className="panel-title"><div><h3>네트워크 상태</h3><p>데이터 저장 및 무결성 상태</p></div><span className="live-dot"/></div>
            <div className="network-row"><span className="network-icon"><Icon name="shield"/></span><div><b>Hash Chain</b><small>SHA-256 · Previous Hash</small></div><span className="mini-badge">ACTIVE</span></div>
            <div className="network-row"><span className="network-icon blue"><Icon name="box"/></span><div><b>MySQL Database</b><small>거래 데이터 영구 저장</small></div><span className={`mini-badge ${health ? "" : "off"}`}>{health ? "ONLINE" : "OFFLINE"}</span></div>
            <button className="verify-btn" disabled={busy} onClick={verifyChain}><Icon name="shield" size={16}/> {busy ? "검증 중..." : "블록체인 무결성 검증"}</button>
            {verify && <div className={`verify-result ${verify.valid ? "pass" : "fail"}`}><b>{verify.valid ? "✓ 검증 성공" : "⚠ 검증 실패"}</b><span>{verify.valid ? `${verify.checked}개 블록의 연결과 해시가 정상입니다.` : `Block #${verify.failedId} · ${verify.reason}`}</span></div>}
          </div>

          <div className="panel chain-panel"><div className="panel-title"><div><h3>블록체인 구조</h3><p>연결된 블록의 구조</p></div><span className="chain-count">{summary.total} BLOCKS</span></div>
            <div className="chain-visual"><div className="chain-node"><span>GENESIS</span><b>초기 블록</b><small>00000000…0000</small></div><div className="chain-connector"/><div className="chain-node active-node"><span>LATEST BLOCK</span><b>최근 거래 기록</b><small>{blocks[0] ? short(blocks[0].block_hash) : "기록 대기 중"}</small></div></div>
            <div className="chain-note">각 블록은 이전 블록의 해시값을 포함하여 연결됩니다.</div>
          </div>
        </div>
      </section>
      </>}

      {activePage === "assets" && <section className="workspace-page">
        <div className="page-section-heading"><div><h2>내 자산 현황</h2><p>블록에 확정된 거래만 잔액에 반영됩니다.</p></div><button className="primary-btn" onClick={() => setModal(true)}><Icon name="plus" size={16}/> 거래 추가</button></div>
        <div className="asset-summary-grid">
          <article className="asset-summary-card featured"><span>현재 자산 잔액</span><strong>{money(balance)}</strong><small>시작 자산 + 수입 - 지출</small></article>
          <article className="asset-summary-card"><span>시작 자산</span><strong>{money(summary.openingBalance)}</strong><small>직접 설정한 기준 금액</small></article>
          <article className="asset-summary-card"><span>누적 수입</span><strong className="green-text">+{money(summary.income)}</strong><small>등록된 수입 거래</small></article>
          <article className="asset-summary-card"><span>누적 지출</span><strong>{money(summary.expense)}</strong><small>등록된 지출 거래</small></article>
        </div>
        <p className="asset-coin-note">시뮬레이션 코인 잔액: {coins(summary.coinBalance)}. 원화 자산과 별도이며, 네트워크 수수료는 소각됩니다.</p>
        <div className="asset-details-grid">
          <div className="panel asset-settings-card">
            <div className="panel-title"><div><h3>시작 자산 기준</h3><p>계좌를 나누지 않고 총액으로 관리합니다.</p></div><span className="metric-icon"><Icon name="wallet"/></span></div>
            <strong>{money(summary.openingBalance)}</strong>
            <button className="secondary-btn" onClick={() => { setAssetForm(String(settings?.openingBalance ?? 0)); setAssetModal(true); }}>시작 자산 수정</button>
          </div>
          <div className="panel">
            <div className="panel-title"><div><h3>최근 자산 변동</h3><p>최근 등록한 거래 내역</p></div></div>
            {transactions.filter(t => t.type !== "split").length ? <div className="asset-activity">{transactions.filter(t => t.type !== "split").slice(0, 6).map(t => <div className="asset-activity-row" key={t.id}>
              <span className={`activity-mark ${t.type}`}>{t.type === "income" ? "+" : "−"}</span>
              <div><b>{t.title}</b><small>{t.category} · {new Date(t.created_at).toLocaleDateString("ko-KR")} · {t.status === "pending" ? "블록 대기 중" : `BLOCK #${t.block_id}`}</small></div>
              <strong className={t.type === "income" ? "green-text" : ""}>{t.type === "income" ? "+" : "−"}{money(t.amount)}</strong>
            </div>)}</div> : <div className="empty">아직 등록된 거래가 없습니다.</div>}
          </div>
        </div>
      </section>}

      {activePage === "shared" && <section className="workspace-page">
        <div className="page-section-heading"><div><h2>공동 지출 정산</h2><p>기존 결제 블록을 원본으로 삼고, 분할 등록과 이후 정산을 새 블록으로 연결합니다.</p></div></div>
        <div className="shared-layout">
          <form className="panel shared-form" onSubmit={submitSharedExpense}>
            <div className="panel-title"><div><h3>결제 내역 나누기</h3><p>이미 등록된 지출 거래를 선택하세요.</p></div><span className="metric-icon"><Icon name="users"/></span></div>
            <label htmlFor="shared-original">원본 결제</label>
            <select id="shared-original" required value={sharedForm.originalTransactionId} onChange={e => setSharedForm({...sharedForm, originalTransactionId:e.target.value})}>
              <option value="">지출 내역 선택</option>
              {eligibleExpenses.map(transaction => <option key={transaction.id} value={transaction.id}>#{transaction.id} · {transaction.title} · {money(transaction.amount)}</option>)}
            </select>
            {!eligibleExpenses.length && <p className="form-hint">공동 지출로 나눌 수 있는 지출 거래가 없습니다. 먼저 거래를 등록하세요.</p>}
            <div className="participant-heading"><div><b>정산 받을 참여자</b><small>나중에 각 참여자가 갚을 금액을 입력하세요.</small></div><span>{sharedForm.participants.length}/5</span></div>
            <div className="participant-inputs">{sharedForm.participants.map((participant, index) => <div className="participant-input-row" key={index}>
              <input required maxLength="30" aria-label={`참여자 ${index + 1} 이름`} placeholder="이름" value={participant.name} onChange={e => setSharedForm({...sharedForm, participants:sharedForm.participants.map((item, itemIndex) => itemIndex === index ? {...item,name:e.target.value} : item)})}/>
              <input required type="number" min="1" step="1" aria-label={`참여자 ${index + 1} 분담 금액`} placeholder="분담 금액 (원)" value={participant.shareAmount} onChange={e => setSharedForm({...sharedForm, participants:sharedForm.participants.map((item, itemIndex) => itemIndex === index ? {...item,shareAmount:e.target.value} : item)})}/>
              {sharedForm.participants.length > 1 && <button type="button" className="remove-participant" aria-label="참여자 삭제" onClick={() => setSharedForm({...sharedForm, participants:sharedForm.participants.filter((_, itemIndex) => itemIndex !== index)})}>×</button>}
            </div>)}</div>
            <button type="button" className="add-participant" disabled={sharedForm.participants.length >= 5} onClick={() => setSharedForm({...sharedForm, participants:[...sharedForm.participants,{name:"",shareAmount:""}]})}>＋ 참여자 추가</button>
            <div className={`share-summary ${selectedSharedExpense && sharedShareTotal > Number(selectedSharedExpense.amount) ? "invalid" : ""}`}>
              <div><span>정산 대상 합계</span><strong>{money(sharedShareTotal)}</strong></div>
              {selectedSharedExpense && <div><span>내 부담 예상</span><strong>{money(Number(selectedSharedExpense.amount) - sharedShareTotal)}</strong></div>}
            </div>
            <p className="form-hint">분할 정보는 대기 거래로 등록되며, 블록 생성 시 체인에 포함됩니다. 참여자 부담 합계는 결제 금액을 넘을 수 없습니다.</p>
            <button className="primary-btn shared-submit" disabled={busy || !eligibleExpenses.length || !selectedSharedExpense || sharedShareTotal > Number(selectedSharedExpense.amount)}>{busy ? "등록 중..." : "분할 내역 등록"}</button>
          </form>

          <div className="shared-groups">
            {sharedExpenses.length ? sharedExpenses.map(group => <article className="panel shared-group" key={group.id}>
              <div className="shared-group-heading"><div><span className="eyebrow">원본 TX #{group.originalTransactionId} · BLOCK #{group.originalBlockId}</span><h3>{group.originalTitle}</h3><small>{new Date(group.createdAt).toLocaleDateString("ko-KR")} · {money(group.originalAmount)}</small></div><span className="split-block-badge">{group.splitBlockId ? `분할 BLOCK #${group.splitBlockId}` : `분할 TX #${group.splitTransactionId} · 대기 중`}</span></div>
              <div className="shared-own-share"><span>내 부담 예상</span><strong>{money(group.originalAmount - group.participants.reduce((total, participant) => total + participant.shareAmount, 0))}</strong></div>
              <div className="shared-participants">{group.participants.map(participant => <div className="shared-participant" key={participant.id}>
                <div className="shared-participant-heading"><div><b>{participant.name}</b><span className={`settlement-status ${participant.pendingAmount > 0 || participant.paidAmount > 0 ? "partial" : ""}`}>{participant.pendingAmount > 0 ? "블록 확정 대기" : participant.dueAmount === 0 ? "정산 완료" : participant.paidAmount > 0 ? "일부 정산" : "미정산"}</span></div><strong>{money(participant.dueAmount)}<small> 남음 / {money(participant.shareAmount)}</small></strong></div>
                {participant.pendingAmount > 0 && <p className="pending-settlement-note">{money(participant.pendingAmount)} 정산 거래가 블록 확정을 기다리고 있습니다.</p>}
                {participant.remainingAmount > 0 && <div className="settlement-entry"><input aria-label={`${participant.name} 정산 금액`} type="number" min="1" max={participant.remainingAmount} step="1" placeholder="받은 금액 (원)" value={settlementAmounts[participant.id] ?? ""} onChange={e => setSettlementAmounts({...settlementAmounts,[participant.id]:e.target.value})}/><button type="button" className="secondary-btn" disabled={busy} onClick={() => recordSettlement(participant.id)}>정산 대기 등록</button></div>}
                {participant.settlements.length > 0 && <div className="settlement-history">{participant.settlements.slice().reverse().map(settlement => <div key={settlement.id}><span>+{money(settlement.amount)} · {new Date(settlement.createdAt).toLocaleDateString("ko-KR")}</span><small>{settlement.status === "pending" ? `TX #${settlement.id} · 블록 대기` : `BLOCK #${settlement.blockId} · ${short(settlement.blockHash)}`}</small></div>)}</div>}
              </div>)}</div>
              <p className="form-hint">정산 거래는 대기 풀에 등록되고, 블록 생성 시 원본 결제를 참조하는 블록에 포함됩니다.</p>
            </article>) : <div className="panel empty">아직 등록된 공동 지출이 없습니다.</div>}
          </div>
        </div>
      </section>}

      {activePage === "explorer" && <section className="workspace-page">
        <div className="page-section-heading"><div><h2>블록 탐색기</h2><p>Proof of Work · 한 블록에 여러 거래 포함 · 보상 10 BLC · 거래당 수수료 1 BLC</p></div><div className="explorer-actions"><button type="button" className="primary-btn" disabled={busy || !pendingTransactions.length} onClick={minePending}>대기 거래 블록 생성 ({pendingTransactions.length})</button><button type="button" className="verify-btn explorer-verify" disabled={busy} onClick={verifyChain}><Icon name="shield" size={16}/>{busy ? "검증 중..." : "체인 검증"}</button></div></div>
        {verify && <div className={`verify-result explorer-result ${verify.valid ? "pass" : "fail"}`}><b>{verify.valid ? "✓ 검증 성공" : "⚠ 검증 실패"}</b><span>{verify.valid ? `${verify.checked}개 블록의 연결과 해시가 정상입니다.` : `Block #${verify.failedId} · ${verify.reason}`}</span></div>}
        <div className="panel chain-anchor-panel">
          <div>
            <div className="panel-title"><div><h3>Sepolia 테스트넷 앵커</h3><p>앱 블록의 해시와 거래 건수만 기록합니다. 거래명·금액·메모는 전송하지 않습니다.</p></div><span className={`mini-badge ${walletAddress ? "" : "off"}`}>{walletAddress ? "WALLET CONNECTED" : "WALLET DISCONNECTED"}</span></div>
            {walletAddress && <small className="wallet-address">MetaMask · {walletAddress}</small>}
            {anchorContractAddress && <a className="chain-anchor-contract" href={`${SEPOLIA_EXPLORER}/address/${anchorContractAddress}`} target="_blank" rel="noreferrer">앵커 계약 보기 · {anchorContractAddress}</a>}
            <p className="chain-anchor-note">Sepolia 테스트 ETH가 필요합니다. 실제 ETH는 사용되지 않으며 지갑 서명은 MetaMask에서 직접 확인하세요.</p>
            {anchorError && <p className="chain-anchor-error">{anchorError}</p>}
            {walletAddress && anchorContractAddress && nextAnchorBlock &&
              nextAnchorBlock.previous_hash.toLowerCase() !== anchorLastHash.slice(2).toLowerCase() &&
              <p className="chain-anchor-error">현재 앱 원장과 기존 온체인 앵커의 순서가 다릅니다. 새 앵커 계약을 배포해 연결을 시작하세요.</p>}
          </div>
          <div className="chain-anchor-actions">
            {!walletAddress
              ? <button type="button" className="primary-btn" disabled={busy} onClick={connectWallet}>MetaMask 연결</button>
              : !anchorContractAddress
                ? <button type="button" className="primary-btn" disabled={busy} onClick={deployAnchorContract}>{busy ? "배포 확인 중..." : "앵커 계약 배포"}</button>
                : <div className="chain-anchor-button-group">
                  <button type="button" className="secondary-btn" disabled={busy} onClick={async () => {
                  try {
                    await refreshOnchainAnchors(new BrowserProvider(window.ethereum), anchorContractAddress);
                    notify("Sepolia 앵커 상태를 새로고침했습니다.");
                  } catch (e) {
                    setAnchorError(e.message);
                    notify(e.message);
                  }
                }}>온체인 상태 새로고침</button>
                  <button type="button" className="secondary-btn" disabled={busy} onClick={deployAnchorContract}>새 앵커 계약 배포</button>
                </div>}
          </div>
        </div>
        <div className="panel pending-panel">
          <div className="panel-title"><div><h3>대기 거래 풀</h3><p>거래를 모아 한 번에 블록으로 확정합니다. 확정 전에는 자산 잔액에 반영되지 않습니다.</p></div><span className="chain-count">{pendingTransactions.length} PENDING</span></div>
          {visiblePendingTransactions.length ? <div className="pending-list">{visiblePendingTransactions.map(transaction => <div className="pending-row" key={transaction.id}>
            <div><b>{transaction.title}</b><small>TX #{transaction.id} · {transaction.category} · {new Date(transaction.created_at).toLocaleString("ko-KR")}</small></div>
            <span className={`type ${transaction.type}`}>{transactionLabel(transaction.type)}</span>
            <strong>{transactionAmount(transaction)}</strong>
          </div>)}</div> : <div className="empty">{pendingTransactions.length ? "검색 조건에 맞는 대기 거래가 없습니다." : "대기 중인 거래가 없습니다."}</div>}
          <p className="form-hint">블록 생성 시 대기 중인 거래를 하나의 블록에 포함하고, 거래별 수수료와 블록 보상을 적용합니다.</p>
        </div>
        <div className="panel explorer-panel">
          <div className="filters"><div className="search"><Icon name="search" size={16}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="블록 또는 거래 검색"/></div><select value={filter} onChange={e => setFilter(e.target.value)}><option value="all">전체 유형</option><option value="income">수입</option><option value="expense">지출</option><option value="split">분할 설정</option></select></div>
          <div className="explorer-count">총 {visibleBlocks.length}개 블록 · 최신 블록부터 표시</div>
          <div className="block-list">{visibleBlocks.length ? visibleBlocks.map(block => <article className="block-card" key={block.id}>
            <div className="block-card-heading"><div><span className="block-number">BLOCK #{String(block.id).padStart(5, "0")}</span><span className="type split">{block.transactions.length}건 거래</span></div><strong>+{coins(block.mining_reward)} 보상</strong></div>
            <h3>{block.format_version === 1 ? "이전 형식 블록" : "거래 묶음 블록"}</h3>
            <div className="block-meta"><span>{new Date(block.created_at).toLocaleString("ko-KR")}</span><span>{block.format_version === 1 ? "이전 블록 데이터 보존" : `총 수수료 ${coins(block.gas_fee)}`}</span></div>
            <div className="block-transactions">{block.transactions.map(transaction => <div className="block-transaction-row" key={transaction.id}>
              <div><b>{transaction.title}</b><small>TX #{transaction.id} · {transaction.category}{transaction.related_transaction_id ? ` · 원거래 TX #${transaction.related_transaction_id}` : ""}</small></div>
              <span className={`type ${transaction.type}`}>{transactionLabel(transaction.type)}</span>
              <strong className={transaction.type === "income" ? "green-text" : ""}>{transactionAmount(transaction)}</strong>
            </div>)}</div>
            <div className="mining-status mined">채굴 완료 · nonce {block.nonce} · 난이도 {block.difficulty || "—"} · 보상 +{coins(block.mining_reward)} · {block.gas_fee === null ? "과거 수수료 미적용" : `수수료 -${coins(block.gas_fee)} 소각`}</div>
            <div className="chain-anchor-row">
              {onchainAnchors[block.block_hash.toLowerCase()]
                ? <span className="chain-anchor-confirmed">Sepolia 기록 완료 · 앵커 #{onchainAnchors[block.block_hash.toLowerCase()].index}</span>
                : <span className="chain-anchor-pending">Sepolia 미기록</span>}
              {block.anchor_tx_hash && <a href={`${SEPOLIA_EXPLORER}/tx/${block.anchor_tx_hash}`} target="_blank" rel="noreferrer">트랜잭션 보기</a>}
              {nextAnchorBlock?.id === block.id && !onchainAnchors[block.block_hash.toLowerCase()] && <button
                type="button"
                className="secondary-btn"
                disabled={busy || !walletAddress || !anchorContractAddress || block.previous_hash.toLowerCase() !== anchorLastHash.slice(2).toLowerCase()}
                onClick={() => anchorBlockOnchain(block)}
              >{anchoringBlockId === block.id ? "MetaMask 확인 대기..." : "해시를 Sepolia에 기록"}</button>}
            </div>
            <details className="hash-details"><summary>블록 해시 정보 보기</summary><dl>
              <div><dt>블록 내 거래</dt><dd>{block.transactions.length}건</dd></div>
              <div><dt>작업 증명 난이도</dt><dd>{block.difficulty ? `${block.difficulty} (해시 앞자리 0 ${block.difficulty}개)` : "이전 블록"}</dd></div>
              <div><dt>Nonce</dt><dd>{block.difficulty ? block.nonce : "—"}</dd></div>
              <div><dt>채굴 보상</dt><dd>{coins(block.mining_reward)}</dd></div>
              <div><dt>블록 수수료 합계 (소각)</dt><dd>{block.gas_fee === null ? "이전 버전" : coins(block.gas_fee)}</dd></div>
              <div><dt>이전 블록 해시</dt><dd><code>{block.previous_hash}</code></dd></div>
              <div><dt>현재 블록 해시</dt><dd><code>{block.block_hash}</code></dd></div>
            </dl></details>
          </article>) : <div className="empty">검색 조건에 맞는 블록이 없습니다.</div>}</div>
        </div>
      </section>}
      <footer>© 2026 BlockLedger · Personal finance ledger</footer>
    </main>

    {(assetModal || needsAssetSetup) && <div className="modal-backdrop"><form className="modal" onSubmit={saveAssets}>
      <div className="modal-head"><div><span className="eyebrow">ASSET SETUP</span><h2>{needsAssetSetup ? "시작 자산 설정" : "자산 설정"}</h2><p>현재 보유한 자산 총액을 입력하세요. 거래 내역과 별도로 저장됩니다.</p></div>{!needsAssetSetup && <button type="button" className="close" onClick={() => setAssetModal(false)}>×</button>}</div>
      <label htmlFor="opening-balance">시작 자산 총액 (원)</label>
      <input id="opening-balance" autoFocus required type="number" min="0" step="1" placeholder="0" value={assetForm} onChange={e => setAssetForm(e.target.value)}/>
      <div className="modal-actions">{!needsAssetSetup && <button type="button" className="cancel" onClick={() => setAssetModal(false)}>취소</button>}<button className="primary-btn" disabled={busy}>{busy ? "저장 중..." : "자산 저장"}</button></div>
    </form></div>}

    {modal && <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && setModal(false)}><form className="modal" onSubmit={submit}>
      <div className="modal-head"><div><span className="eyebrow">NEW TRANSACTION</span><h2>새 거래 추가</h2><p>새로운 거래를 원장에 기록합니다.</p></div><button type="button" className="close" onClick={() => setModal(false)}>×</button></div>
      <label>거래 유형</label><div className="segmented"><button type="button" className={form.type === "income" ? "selected" : ""} onClick={() => setForm({...form,type:"income"})}>＋ 수입</button><button type="button" className={form.type === "expense" ? "selected" : ""} onClick={() => setForm({...form,type:"expense"})}>－ 지출</button></div>
      <label>거래명</label><input required maxLength="120" placeholder="예: 점심 식사" value={form.title} onChange={e => setForm({...form,title:e.target.value})}/>
      <div className="form-row"><div><label>카테고리</label><select value={form.category} onChange={e => setForm({...form,category:e.target.value})}>{["식비","급여","주거","교통","쇼핑","부수입","문화생활","기타"].map(x => <option key={x}>{x}</option>)}</select></div><div><label>금액 (원)</label><input required type="number" min="1" step="1" placeholder="0" value={form.amount} onChange={e => setForm({...form,amount:e.target.value})}/></div></div>
      <label>메모 (선택)</label><textarea maxLength="500" placeholder="거래에 대한 간단한 설명" value={form.memo} onChange={e => setForm({...form,memo:e.target.value})}/>
      <p className="token-fee-note">거래는 블록 생성 전까지 대기합니다. 채굴 시 블록 보상 +10 BLC · 각 거래 수수료 {Number(summary.coinBalance) >= 1 ? "1 BLC (소각)" : "잔액 부족 시 면제"}</p>
      <div className="modal-actions"><button type="button" className="cancel" onClick={() => setModal(false)}>취소</button><button className="primary-btn" disabled={busy}>{busy ? "저장 중..." : "거래 기록하기"}</button></div>
    </form></div>}
    {toast && <div className="toast">{toast}</div>}
  </div>;
}

createRoot(document.getElementById("root")).render(<App />);
