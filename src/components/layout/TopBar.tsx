import { Bell, Plus } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { NavSection } from '../../types/rahbar';
import { PWAInstallButton } from '../pwa/PWAInstallUI';
import { NAV_ITEMS } from './Sidebar';

interface TopBarProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  onNewChat: () => void;
}

export function TopBar({ active, onSelect, onNewChat }: TopBarProps) {
  const { notifications, markAllNotificationsRead } = useAuth();
  const [notifOpen, setNotifOpen] = useState(false);

  const safeNotifications = Array.isArray(notifications) ? notifications : [];
  const currentNav = NAV_ITEMS.find((n) => n.id === active);
  const unreadCount = safeNotifications.filter((n) => !n.isRead).length;

  return (
    <header className="h-14 shrink-0 border-b border-slate-800/80 bg-[#070B14]/95 backdrop-blur-sm px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4 lg:gap-8">
      {/* Zone 1: Brand / Active Workspace Breadcrumb */}
      <div className="flex items-center gap-2 min-w-0">
        <span className="lg:hidden font-display font-bold text-sm sm:text-base text-slate-100 whitespace-nowrap shrink-0">
          RAHBAR AI
        </span>
        <span className="lg:hidden text-slate-600" aria-hidden="true">/</span>
        <h1 className="font-display font-semibold text-xs sm:text-sm lg:text-base text-slate-100 truncate whitespace-nowrap">
          {currentNav?.label || 'Home'}
        </h1>
      </div>

      {/* Zone 2: Concise single-line navigation links */}
      <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
        <button
          type="button"
          onClick={() => onSelect('home')}
          className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 ${
            active === 'home' ? 'text-slate-100' : ''
          }`}
        >
          Dashboard
        </button>
        <button
          type="button"
          onClick={() => onSelect('chat')}
          className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 ${
            active === 'chat' ? 'text-slate-100' : ''
          }`}
        >
          AI Chat
        </button>
        <button
          type="button"
          onClick={() => onSelect('agents')}
          className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 ${
            active === 'agents' ? 'text-slate-100' : ''
          }`}
        >
          Agents
        </button>
        <button
          type="button"
          onClick={() => onSelect('research')}
          className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 ${
            active === 'research' ? 'text-slate-100' : ''
          }`}
        >
          Research
        </button>
      </nav>

      {/* Zone 3: Primary action + install + notification trigger */}
      <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0 relative">
        <PWAInstallButton compact />

        <button
          type="button"
          onClick={() => setNotifOpen((v) => !v)}
          aria-label="Notifications"
          className="relative p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 transition-colors"
        >
          <Bell className="w-4 h-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-blue-600 text-[10px] font-mono tabular-nums text-white flex items-center justify-center">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onNewChat}
          className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 min-h-[36px] rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">New Chat</span>
          <span className="sm:hidden">Chat</span>
        </button>

        {notifOpen && (
          <div className="absolute right-0 top-12 w-80 sm:w-96 rounded-xl border border-slate-800 bg-[#0B1222] shadow-2xl z-50 overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
              <span className="text-xs font-semibold text-slate-200">Notifications</span>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => markAllNotificationsRead()}
                  className="text-xs text-blue-400 hover:text-blue-300"
                >
                  Mark all read
                </button>
              )}
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70">
              {safeNotifications.length === 0 ? (
                <div className="p-4 text-xs text-slate-400 text-center">
                  No notifications yet.
                </div>
              ) : (
                safeNotifications.slice(0, 12).map((n) => (
                  <div
                    key={n.id}
                    className={`p-3.5 text-xs ${
                      n.isRead ? 'bg-transparent text-slate-400' : 'bg-blue-950/20 text-slate-200'
                    }`}
                  >
                    <div className="font-medium text-slate-100 mb-0.5">{n.title}</div>
                    <div className="text-slate-400 leading-relaxed">{n.message}</div>
                    <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500">
                      {new Date(n.createdAt).toLocaleString()}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
