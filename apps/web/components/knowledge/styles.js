// ── Styles ──
export const S = {
  mutationAlert: { position: 'fixed', bottom: 76, left: 16, right: 16, zIndex: 200, maxWidth: 560, margin: 0, padding: '12px 16px', borderRadius: 8, background: 'var(--bg-1)', border: '1px solid var(--accent)', color: 'var(--text)', fontSize: 13 },
  // Shell
  shell: { display: 'flex', minHeight: '100vh', background: 'linear-gradient(170deg,var(--bg-0),var(--bg-1) 40%,var(--bg-2))', fontFamily: "var(--font-body)", color: 'var(--text)' },

  // Left panel
  listPanel: { width: 380, minWidth: 380, maxWidth: 380, borderRight: '1px solid rgba(255,255,255,0.06)', display: 'flex', flexDirection: 'column', height: '100vh', position: 'sticky', top: 0 },
  listFull: { flex: 1, display: 'flex', flexDirection: 'column', minHeight: '100dvh' },
  listHeader: { padding: '14px 16px 8px', borderBottom: '1px solid rgba(255,255,255,0.06)', flexShrink: 0 },
  listHeaderTop: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 },
  homeLink: { color: 'rgba(232,230,225,0.35)', textDecoration: 'none', display: 'flex' },
  listTitle: { margin: 0, fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, flex: 1 },
  listCount: { fontSize: 11, color: 'rgba(232,230,225,0.3)', background: 'rgba(255,255,255,0.06)', padding: '2px 8px', borderRadius: 10 },
  searchForm: { marginBottom: 8 },
  searchBox: { display: 'flex', alignItems: 'center', gap: 6, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 8, padding: '6px 10px', color: 'rgba(232,230,225,0.35)' },
  searchInp: { flex: 1, background: 'none', border: 'none', outline: 'none', color: 'var(--text)', fontSize: 12 },
  filterRow: { display: 'flex', gap: 6, flexWrap: 'wrap' },
  sel: { background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 5, color: 'var(--text)', fontSize: 11, padding: '3px 6px', outline: 'none', cursor: 'pointer' },
  clearBtn: { background: 'none', border: '1px solid rgba(232,130,100,0.25)', borderRadius: 5, color: 'rgba(232,130,100,0.7)', fontSize: 11, padding: '2px 8px', cursor: 'pointer' },

  listScroll: { flex: 1, overflowY: 'auto' },

  // List item
  item: { padding: '12px 16px', borderBottom: '1px solid rgba(255,255,255,0.03)', cursor: 'pointer', transition: 'background .15s' },
  itemTop: { display: 'flex', alignItems: 'flex-start', gap: 8 },
  itemCheck: { background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex', flexShrink: 0, marginTop: 2 },
  itemTitle: { margin: 0, fontSize: 13, lineHeight: 1.5, flex: 1 },
  itemSummary: { margin: '4px 0 0 22px', fontSize: 11, color: 'rgba(232,230,225,0.35)', lineHeight: 1.5, overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' },
  itemMeta: { display: 'flex', gap: 8, marginTop: 4, marginLeft: 22, fontSize: 10 },
  itemFolder: { color: 'var(--accent)', fontWeight: 500 },
  itemTime: { color: 'rgba(232,230,225,0.25)' },
  itemTags: { display: 'flex', gap: 3, marginTop: 5, marginLeft: 22, flexWrap: 'wrap' },
  itemTag: { background: 'rgba(78,205,196,0.08)', border: '1px solid rgba(78,205,196,0.12)', borderRadius: 3, padding: '0 5px', fontSize: 9, color: 'rgba(78,205,196,0.7)' },
  itemTagMore: { fontSize: 9, color: 'rgba(232,230,225,0.2)' },
  ytBadge: { display: 'inline-flex', alignItems: 'center', color: '#ff4444', marginRight: 4 },

  // Right reader pane (desktop)
  readerPane: { flex: 1, height: '100vh', display: 'flex', flexDirection: 'column', position: 'sticky', top: 0 },
  readerScroll: { flex: 1, overflowY: 'auto', padding: '28px 36px 60px' },
  readerEmpty: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12 },
  readerEmptyText: { color: 'rgba(232,230,225,0.15)', fontSize: 14 },

  // Mobile reader (fullscreen)
  mobileReader: { position: 'fixed', inset: 0, background: 'var(--bg-0)', zIndex: 100, display: 'flex', flexDirection: 'column' },
  mobileTopBar: { display: 'flex', alignItems: 'center', padding: '14px 16px', borderBottom: '1px solid var(--border)', gap: 10, flexShrink: 0, background: 'var(--glass)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)' },
  backBtn: { background: 'none', border: 'none', color: 'var(--primary)', cursor: 'pointer', padding: 6, display: 'flex', minWidth: 32, minHeight: 32, alignItems: 'center', justifyContent: 'center' },
  mobileTopTitle: { flex: 1, fontSize: 13, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  readToggle: { background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, minWidth: 32, minHeight: 32 },
  mobileScroll: { flex: 1, overflowY: 'auto', padding: '20px 20px 60px', WebkitOverflowScrolling: 'touch' },

  // Reader content
  readerTitle: { margin: '0 0 12px', fontSize: 20, fontWeight: 700, lineHeight: 1.4, fontFamily: 'var(--font-display)' },
  readerMeta: { display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12, fontSize: 12, flexWrap: 'wrap' },
  sourceInfo: { marginBottom: 10, fontSize: 13 },
  sourceName: { color: 'var(--primary)', fontWeight: 600 },
  sourceAuthor: { color: 'rgba(232,230,225,0.5)' },
  rMetaFolder: { color: 'var(--accent)', fontWeight: 600 },
  rMetaTime: { color: 'rgba(232,230,225,0.35)' },
  rMetaChannel: { color: 'rgba(232,230,225,0.2)', textTransform: 'uppercase', fontSize: 10 },
  rMetaLink: { color: 'rgba(232,230,225,0.35)', display: 'flex', alignItems: 'center', gap: 3, textDecoration: 'none', fontSize: 11 },
  rTags: { display: 'flex', gap: 4, marginBottom: 16, flexWrap: 'wrap' },
  rTag: { background: 'rgba(78,205,196,0.1)', border: '1px solid rgba(78,205,196,0.15)', borderRadius: 4, padding: '2px 8px', fontSize: 11, color: 'rgba(78,205,196,0.8)' },

  // AI Summary card
  aiSummary: { background: 'rgba(124,111,224,0.06)', border: '1px solid rgba(124,111,224,0.12)', borderRadius: 10, padding: '14px 16px', marginBottom: 20 },
  aiSummaryHead: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--accent)', marginBottom: 6 },
  aiSummaryText: { margin: 0, fontSize: 13, lineHeight: 1.7, color: 'rgba(232,230,225,0.7)' },

  // YouTube
  ytWrap: { position: 'relative', width: '100%', paddingBottom: '56.25%', marginBottom: 20, borderRadius: 10, overflow: 'hidden', background: '#000' },
  ytFrame: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', border: 'none' },

  // Content
  contentLoading: { textAlign: 'center', padding: 24, color: 'rgba(232,230,225,0.25)', fontSize: 12 },
  noContent: { textAlign: 'center', padding: '32px 16px', background: 'rgba(255,255,255,0.02)', borderRadius: 10, marginTop: 16 },
  noContentText: { color: 'rgba(232,230,225,0.35)', fontSize: 13, margin: '0 0 12px' },
  noContentLink: { color: 'var(--primary)', fontSize: 13, textDecoration: 'none', fontWeight: 500 },
  contentBody: { fontSize: 14, lineHeight: 1.85, color: 'rgba(232,230,225,0.72)', overflowWrap: 'break-word', wordBreak: 'break-word', maxWidth: '100%', overflow: 'hidden' },

  // Reader bottom actions
  readerBottom: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 32, paddingTop: 16, borderTop: '1px solid rgba(255,255,255,0.05)' },
  markReadBtn: { border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 12, cursor: 'pointer', fontWeight: 600 },
  archiveBtn: { background: 'rgba(212,169,106,0.1)', border: '1px solid rgba(212,169,106,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, color: 'rgba(212,169,106,0.8)', display: 'flex', alignItems: 'center', gap: 4 },
  starBtn: { background: 'none', border: '1px solid rgba(232,169,62,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 },
  translateBtn: { background: 'rgba(78,205,196,0.08)', border: '1px solid rgba(78,205,196,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, color: 'rgba(78,205,196,0.8)', display: 'flex', alignItems: 'center', gap: 4 },
  ttsBtn: { background: 'rgba(78,205,196,0.08)', border: '1px solid rgba(78,205,196,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, color: 'rgba(78,205,196,0.8)', display: 'flex', alignItems: 'center', gap: 4 },
  ttsStopBtn: { background: 'rgba(232,130,100,0.1)', border: '1px solid rgba(232,130,100,0.25)', borderRadius: 8, padding: '8px 10px', fontSize: 12, cursor: 'pointer', color: 'rgba(232,130,100,0.7)', display: 'flex', alignItems: 'center' },
  digestBtn: { background: 'rgba(124,111,224,0.08)', border: '1px solid rgba(124,111,224,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, color: 'rgba(124,111,224,0.8)', display: 'flex', alignItems: 'center', gap: 4 },

  // Digest Card
  digestCard: { background: 'linear-gradient(135deg, rgba(124,111,224,0.06), rgba(78,205,196,0.04))', border: '1px solid rgba(124,111,224,0.15)', borderRadius: 12, padding: '16px 18px', marginBottom: 20 },
  digestHeader: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'rgba(124,111,224,0.9)', marginBottom: 10 },
  digestMeta: { marginLeft: 'auto', fontSize: 10, fontWeight: 400, color: 'rgba(232,230,225,0.35)' },
  digestOneLiner: { margin: '0 0 12px', fontSize: 14, fontWeight: 600, lineHeight: 1.6, color: 'rgba(232,230,225,0.85)' },
  digestSection: { marginBottom: 10 },
  digestSectionTitle: { fontSize: 10, fontWeight: 600, color: 'rgba(124,111,224,0.6)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 },
  digestList: { margin: 0, paddingLeft: 18, listStyle: 'none' },
  digestListItem: { position: 'relative', fontSize: 12, lineHeight: 1.7, color: 'rgba(232,230,225,0.65)', paddingLeft: 2, marginBottom: 2, listStyle: 'disc' },
  digestOutline: { display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'center' },
  digestOutlineItem: { fontSize: 11, color: 'rgba(232,230,225,0.55)', display: 'inline-flex', alignItems: 'center' },
  digestOutlineArrow: { color: 'rgba(78,205,196,0.4)', margin: '0 4px', fontSize: 10 },
  digestTakeaway: { marginTop: 10, padding: '8px 12px', background: 'rgba(78,205,196,0.06)', borderRadius: 6, fontSize: 12, color: 'rgba(78,205,196,0.8)', lineHeight: 1.6 },
  digestLoading: { display: 'flex', alignItems: 'center', gap: 6, padding: '14px 18px', background: 'rgba(124,111,224,0.04)', border: '1px solid rgba(124,111,224,0.1)', borderRadius: 12, marginBottom: 20, fontSize: 12, color: 'rgba(124,111,224,0.6)' },

  // TTS Player Bar (floating at bottom of reader)
  ttsPlayer: { position: 'sticky', bottom: 0, background: 'rgba(8,12,18,0.92)', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)', borderTop: '1px solid rgba(78,205,196,0.15)', padding: '0 16px 12px', zIndex: 50 },
  ttsProgressTrack: { position: 'relative', height: 20, cursor: 'pointer', display: 'flex', alignItems: 'center', paddingTop: 8, background: 'transparent' },
  ttsProgressFill: { position: 'absolute', top: 12, left: 0, height: 3, background: 'var(--primary)', borderRadius: 2, transition: 'width 0.15s ease' },
  ttsProgressThumb: { position: 'absolute', top: 8, width: 10, height: 10, background: 'var(--primary)', borderRadius: '50%', transform: 'translateX(-5px)', transition: 'left 0.15s ease', boxShadow: '0 0 6px rgba(78,205,196,0.5)' },
  ttsControls: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
  ttsTime: { fontSize: 10, color: 'rgba(232,230,225,0.35)', minWidth: 50 },
  ttsControlBtns: { display: 'flex', gap: 12, alignItems: 'center' },
  ttsCtrl: { background: 'none', border: 'none', color: 'rgba(232,230,225,0.7)', cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center' },
  ttsSpeedBtn: { background: 'rgba(78,205,196,0.12)', border: '1px solid rgba(78,205,196,0.2)', borderRadius: 4, padding: '2px 8px', fontSize: 11, fontWeight: 600, color: 'var(--primary)', cursor: 'pointer', minWidth: 36, textAlign: 'center' },
  ttsVoiceBtn: { background: 'rgba(124,111,224,0.12)', border: '1px solid rgba(124,111,224,0.2)', borderRadius: 4, padding: '2px 8px', fontSize: 11, fontWeight: 500, color: 'rgba(124,111,224,0.9)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' },
  voiceDropdown: { position: 'absolute', bottom: '100%', left: 0, marginBottom: 6, background: 'rgba(18,22,30,0.96)', border: '1px solid rgba(124,111,224,0.2)', borderRadius: 8, padding: 4, minWidth: 120, zIndex: 100, backdropFilter: 'blur(12px)', boxShadow: '0 -4px 20px rgba(0,0,0,0.5)' },
  voiceOption: { display: 'block', width: '100%', background: 'none', border: 'none', color: 'rgba(232,230,225,0.7)', fontSize: 12, padding: '7px 12px', cursor: 'pointer', textAlign: 'left', borderRadius: 4 },
  openOriginal: { display: 'flex', alignItems: 'center', gap: 4, color: 'rgba(232,230,225,0.3)', fontSize: 11, textDecoration: 'none' },

  // Pager
  pager: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '14px 0' },
  pgBtn: { background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 6, color: 'var(--text)', padding: '5px 8px', cursor: 'pointer', display: 'flex' },
  pgInfo: { fontSize: 11, color: 'rgba(232,230,225,0.4)' },

  empty: { textAlign: 'center', padding: 40, color: 'rgba(232,230,225,0.25)', fontSize: 12 },

  // ── Workspace switcher (M4 enterprise-view) ──
  wsWrap: { position: 'relative', margin: '2px 0 10px' },
  wsButton: { display: 'flex', alignItems: 'center', gap: 7, width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: '7px 10px', color: 'var(--text)', fontSize: 12, cursor: 'pointer' },
  wsButtonLabel: { flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 },
  wsCaret: { color: 'rgba(232,230,225,0.35)', fontSize: 10 },
  wsDot: (kind) => ({ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: kind === 'org' ? 'var(--accent)' : 'var(--primary)', boxShadow: kind === 'org' ? '0 0 6px rgba(124,111,224,0.5)' : '0 0 6px rgba(78,205,196,0.45)' }),
  wsRole: { fontSize: 9, color: 'rgba(232,230,225,0.5)', background: 'rgba(255,255,255,0.06)', borderRadius: 4, padding: '1px 5px', flexShrink: 0 },
  wsMenu: { position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 6, background: 'rgba(18,22,30,0.97)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, padding: 5, zIndex: 200, backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)', boxShadow: '0 8px 28px rgba(0,0,0,0.55)' },
  wsEmpty: { padding: '10px 12px', fontSize: 12, color: 'rgba(232,230,225,0.35)' },
  wsItem: { display: 'flex', alignItems: 'center', gap: 8, width: '100%', background: 'none', border: 'none', borderRadius: 7, padding: '8px 10px', color: 'var(--text)', fontSize: 12, cursor: 'pointer', textAlign: 'left' },
  wsItemActive: { background: 'rgba(78,205,196,0.1)' },
  wsItemName: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  wsItemKind: { fontSize: 9, color: 'rgba(232,230,225,0.35)', flexShrink: 0 },
  wsDivider: { height: 1, background: 'rgba(255,255,255,0.07)', margin: '5px 2px' },
  wsAddBtn: { width: '100%', background: 'none', border: 'none', color: 'var(--primary)', fontSize: 12, padding: '8px 10px', cursor: 'pointer', textAlign: 'left', fontWeight: 600 },
  wsCreateForm: { display: 'flex', gap: 6, padding: '4px 4px 2px' },
  wsCreateInput: { flex: 1, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 6, color: 'var(--text)', fontSize: 12, padding: '6px 8px', outline: 'none' },
  wsCreateBtn: { background: 'rgba(78,205,196,0.14)', border: '1px solid rgba(78,205,196,0.25)', borderRadius: 6, color: 'var(--primary)', fontSize: 12, padding: '0 12px', cursor: 'pointer', fontWeight: 600 },
  wsError: { padding: '6px 10px', fontSize: 11, color: 'rgba(232,130,100,0.85)' },

  // ── Assign-to-workspace control (in the reading panel) ──
  wsAssignRow: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '4px 0 2px' },
  wsAssignLabel: { fontSize: 11, color: 'rgba(232,230,225,0.4)' },
  wsAssignSelect: { background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 6, color: 'var(--text)', fontSize: 11, padding: '4px 8px', outline: 'none', cursor: 'pointer' },
  wsAssignBtn: { background: 'rgba(124,111,224,0.14)', border: '1px solid rgba(124,111,224,0.25)', borderRadius: 6, color: 'rgba(124,111,224,0.95)', fontSize: 11, padding: '4px 12px', cursor: 'pointer', fontWeight: 600 },
  wsAssignBtnDisabled: { opacity: 0.4, cursor: 'not-allowed' },
  wsAssignStatus: { fontSize: 11, color: 'var(--primary)' },
  wsAssignError: { fontSize: 11, color: 'rgba(232,130,100,0.85)' },
};
