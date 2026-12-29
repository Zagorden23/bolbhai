import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Check,
  Clock,
  Library,
  LogOut,
  Menu,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  SearchX,
  Settings,
  Sparkles,
  SquarePen,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { Logo, LogoMark } from './Logo.jsx';
import CommandPalette from './CommandPalette.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import KarjakCapsule from './KarjakCapsule.jsx';
import WordSuggest from './WordSuggest.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { cn, initials, timeAgo } from '../lib/utils.js';

const NAV = [
  { to: '/karjak', label: 'Karjak Live', icon: Sparkles },
  { to: '/app', label: 'Chat', icon: MessageSquare, end: false, match: (p) => p.startsWith('/app') },
  { to: '/autopilot', label: 'Autopilot', icon: Zap },
  { to: '/library', label: 'Library', icon: Library },
  { to: '/insights', label: 'Insights', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const MOBILE_TABS = [
  { to: '/karjak', label: 'Karjak', icon: Sparkles },
  { to: '/app', label: 'Chat', icon: MessageSquare, match: (p) => p.startsWith('/app') },
  { to: '/autopilot', label: 'Auto', icon: Zap },
  { to: '/library', label: 'Library', icon: Library },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const SHORTCUT = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';

const PAGE_TITLES = { '/karjak': 'Karjak Live', '/app': 'Workspace', '/autopilot': 'Autopilot', '/library': 'Library', '/insights': 'Insights', '/settings': 'Settings' };

function sortConversations(list) {
  return [...list].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    return new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0);
  });
}

export default function AppShell() {
  const { user, logout, notify, words } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const [conversations, setConversations] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [renaming, setRenaming] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const renameRef = useRef(null);
  const searchRef = useRef(null);

  const refreshConversations = useCallback(async (q = '') => {
    try {
      const data = await api.get(`/conversations?limit=80${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`);
      setConversations(sortConversations(data.conversations || []));
    } catch (err) {
      if (err?.status !== 401) notify(err?.message || 'Could not load conversations.', 'error');
    } finally {
      setListLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    const t = setTimeout(() => refreshConversations(query), query ? 180 : 0);
    return () => clearTimeout(t);
  }, [query, refreshConversations]);

  useEffect(() => {
    const onChange = () => refreshConversations(query);
    window.addEventListener('bb:conversations-changed', onChange);
    return () => window.removeEventListener('bb:conversations-changed', onChange);
  }, [refreshConversations, query]);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (renaming) {
      setTimeout(() => {
        renameRef.current?.focus();
        renameRef.current?.select();
      }, 20);
    }
  }, [renaming]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const activeConvoId = useMemo(() => {
    const m = /^\/app\/c\/([^/]+)/.exec(location.pathname);
    return m ? m[1] : null;
  }, [location.pathname]);

  const pageTitle = useMemo(() => {
    for (const [prefix, title] of Object.entries(PAGE_TITLES)) {
      if (location.pathname.startsWith(prefix)) return title;
    }
    return 'BolBhai';
  }, [location.pathname]);

  const emitChanged = () => window.dispatchEvent(new CustomEvent('bb:conversations-changed'));

  const startRename = (c, e) => {
    e.preventDefault();
    e.stopPropagation();
    setRenaming({ id: c.id, title: c.title });
  };

  const saveRename = async (c) => {
    const title = (renaming?.title || '').trim();
    if (!title) {
      setRenaming(null);
      return;
    }
    if (title === c.title) {
      setRenaming(null);
      return;
    }
    try {
      const data = await api.patch(`/conversations/${c.id}`, { title });
      setConversations((prev) => sortConversations(prev.map((x) => (x.id === c.id ? { ...x, title: data.conversation.title } : x))));
      setRenaming(null);
      if (activeConvoId === c.id) window.dispatchEvent(new CustomEvent('bb:active-conversation-updated', { detail: data.conversation }));
    } catch (err) {
      notify(err?.message || 'Could not rename the chat.', 'error');
    }
  };

  const togglePin = async (c, e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      const data = await api.patch(`/conversations/${c.id}`, { pinned: !c.pinned });
      setConversations((prev) => sortConversations(prev.map((x) => (x.id === c.id ? { ...x, pinned: data.conversation.pinned } : x))));
      notify(data.conversation.pinned ? 'Pinned to the top.' : 'Unpinned.', 'success');
    } catch (err) {
      notify(err?.message || 'Could not update the chat.', 'error');
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api.delete(`/conversations/${deleting.id}`);
      setConversations((prev) => prev.filter((x) => x.id !== deleting.id));
      if (activeConvoId === deleting.id) navigate('/app', { state: { newChat: Date.now() } });
      notify('Chat deleted.', 'success');
      setDeleting(null);
    } catch (err) {
      notify(err?.message || 'Could not delete the chat.', 'error');
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    notify('Signed out. See you soon.', 'info');
    navigate('/');
  };

  const newChat = () => {
    navigate('/app', { state: { newChat: Date.now() } });
    setMobileOpen(false);
  };

  return (
    <div className="shell">
      <aside className={cn('sidebar', mobileOpen && 'is-open')}>
        <div className="sidebar-head">
          <Logo to="/app" />
          <button type="button" className="icon-btn sidebar-mobile-close" onClick={() => setMobileOpen(false)} aria-label="Close navigation">
            <X size={18} />
          </button>
        </div>

        <button type="button" className="new-chat-btn" onClick={newChat}>
          <span className="new-chat-icon">
            <SquarePen size={16} />
          </span>
          <span>New chat</span>
          <kbd>{SHORTCUT}</kbd>
        </button>

        <nav className="side-nav" aria-label="Workspace sections">
          {NAV.map((item) => {
            const Icon = item.icon;
            const isActive = item.match ? item.match(location.pathname) : location.pathname.startsWith(item.to);
            return (
              <NavLink key={item.to} to={item.to} className={cn('side-nav-item', isActive && 'is-active')} onClick={() => setMobileOpen(false)}>
                <Icon size={16} />
                <span>{item.label}</span>
                {item.to === '/app' ? <span className="side-nav-count">{conversations.length || ''}</span> : null}
              </NavLink>
            );
          })}
        </nav>

        <div className="side-convos">
          <div className="side-section-head">
            <span>Conversations</span>
            <button type="button" className="icon-btn icon-btn-xs" onClick={() => refreshConversations(query)} title="Refresh conversations" aria-label="Refresh conversations">
              <RefreshCw size={13} />
            </button>
          </div>
          <div className="side-search">
            <Search size={14} />
            <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats…" aria-label="Search conversations" />
            {query ? (
              <button type="button" onClick={() => setQuery('')} aria-label="Clear search">
                <X size={12} />
              </button>
            ) : null}
          </div>
          <WordSuggest texts={words.chats} value={query} onChange={setQuery} inputRef={searchRef} />

          <div className="convo-list">
            {listLoading ? (
              <>
                <div className="convo-skeleton" />
                <div className="convo-skeleton" />
                <div className="convo-skeleton" />
              </>
            ) : conversations.length === 0 ? (
              <div className="side-empty">
                <SearchX size={18} />
                <span>{query ? 'No chats match that search.' : 'No conversations yet. Ask anything to begin.'}</span>
              </div>
            ) : (
              conversations.map((c) => {
                const active = activeConvoId === c.id;
                const isRenaming = renaming?.id === c.id;
                return (
                  <div key={c.id} className={cn('convo-item', active && 'is-active', c.pinned && 'is-pinned')}>
                    {isRenaming ? (
                      <div className="convo-rename">
                        <input
                          ref={renameRef}
                          value={renaming.title}
                          onChange={(e) => setRenaming({ ...renaming, title: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') saveRename(c);
                            if (e.key === 'Escape') setRenaming(null);
                          }}
                          maxLength={120}
                          aria-label="Conversation title"
                        />
                        <button type="button" className="icon-btn icon-btn-xs" onClick={() => saveRename(c)} aria-label="Save title">
                          <Check size={13} />
                        </button>
                        <button type="button" className="icon-btn icon-btn-xs" onClick={() => setRenaming(null)} aria-label="Cancel rename">
                          <X size={13} />
                        </button>
                      </div>
                    ) : (
                      <>
                        <Link to={`/app/c/${c.id}`} className="convo-link" onClick={() => setMobileOpen(false)}>
                          {c.pinned ? <Pin size={12} className="convo-pin" /> : <MessageSquare size={13} className="convo-glyph" />}
                          <span className="convo-text">
                            <span className="convo-title">{c.title}</span>
                            <span className="convo-meta">
                              {c.mode} · {timeAgo(c.lastMessageAt)}
                            </span>
                          </span>
                        </Link>
                        <div className="convo-actions">
                          <button type="button" className="icon-btn icon-btn-xs" onClick={(e) => togglePin(c, e)} title={c.pinned ? 'Unpin' : 'Pin'} aria-label={c.pinned ? 'Unpin conversation' : 'Pin conversation'}>
                            {c.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                          </button>
                          <button type="button" className="icon-btn icon-btn-xs" onClick={(e) => startRename(c, e)} title="Rename" aria-label="Rename conversation">
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn icon-btn-xs icon-btn-danger"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setDeleting(c);
                            }}
                            title="Delete"
                            aria-label="Delete conversation"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="side-user">
          <div className="avatar" style={{ background: user?.avatarColor || '#bf9274' }}>
            {initials(user?.name)}
          </div>
          <div className="side-user-text">
            <strong>{user?.name}</strong>
            <span title={user?.email}>{user?.email}</span>
          </div>
          <button type="button" className="icon-btn" onClick={handleLogout} title="Sign out" aria-label="Sign out">
            <LogOut size={16} />
          </button>
        </div>
      </aside>

      {mobileOpen ? <div className="sidebar-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" /> : null}

      <div className="shell-main">
        <header className="mobile-topbar">
          <button type="button" className="icon-btn" onClick={() => setMobileOpen(true)} aria-label="Open navigation">
            <Menu size={20} />
          </button>
          <div className="mobile-topbar-title">
            <LogoMark size={22} />
            <span>{pageTitle}</span>
          </div>
          <div className="mobile-topbar-actions">
            {location.pathname.startsWith('/app') ? (
              <button type="button" className="icon-btn" onClick={newChat} aria-label="New chat">
                <SquarePen size={18} />
              </button>
            ) : null}
            <button type="button" className="icon-btn" onClick={() => setPaletteOpen(true)} aria-label="Open command palette">
              <Search size={18} />
            </button>
          </div>
        </header>
        <div className="shell-content">
          <Outlet context={{ openPalette: () => setPaletteOpen(true) }} />
        </div>
        <nav className="mobile-bottom-nav" aria-label="Primary navigation">
          {MOBILE_TABS.map((item) => {
            const Icon = item.icon;
            const isActive = item.match ? item.match(location.pathname) : location.pathname.startsWith(item.to);
            return (
              <NavLink key={item.to} to={item.to} className={cn('mobile-bottom-item', isActive && 'is-active')}>
                <Icon size={19} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>
      </div>

      <KarjakCapsule />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => (deleteBusy ? null : setDeleting(null))}
        onConfirm={confirmDelete}
        loading={deleteBusy}
        title="Delete this conversation?"
        message={`“${deleting?.title || ''}” with all of its messages and the files you sent in it will be permanently removed. Artifacts and memories it created stay in your Library.`}
        confirmLabel="Delete chat"
      />
    </div>
  );
}
