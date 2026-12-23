import React, { useState, useRef, useEffect } from 'react';
import { Menu, ChevronDown, LogOut, ShieldCheck, Bell, CheckCheck, Bot } from 'lucide-react';
import { getRoleBadgeStyle, getRoleLabel } from '../utils/permissions';
import { formatShortDate } from '../utils/format';

export default function Header({
  title,
  subtitle,
  user,
  onLogout,
  onOpenMobileMenu,
  notifications = [],
  unreadCount = 0,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  onOpenNotificationsCenter,
  onOpenNotificationPreferences,
  onOpenNotificationItem,
  showAssistantButton = false,
  onOpenAssistant
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const dropdownRef = useRef(null);
  const notifRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setMenuOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setNotifOpen(false);
      }
    };
    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  const roleLoaded = user?.rbacLoaded !== false;
  const roleLabel = roleLoaded
    ? user?.roleLabel || getRoleLabel(user?.role)
    : 'Role unavailable';
  const roleBadgeClass = roleLoaded
    ? getRoleBadgeStyle(user?.role)
    : 'bg-amber-50 text-amber-700 border-amber-200';

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200 px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="lg:hidden p-2 -ml-1 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
          aria-label="Open navigation menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="min-w-0">
          <h1 className="text-base sm:text-lg font-semibold text-slate-900 tracking-tight truncate">
            {title}
          </h1>
          {subtitle && (
            <p className="text-xs text-slate-500 truncate hidden sm:block">{subtitle}</p>
          )}
        </div>
      </div>

      {user && (
        <div className="flex items-center gap-2.5 flex-shrink-0">
          {showAssistantButton && onOpenAssistant && (
            <button
              type="button"
              onClick={onOpenAssistant}
              aria-label="Open Hiring Workflow Assistant"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-blue-200 bg-blue-50/70 text-blue-700 hover:bg-blue-100 text-xs font-semibold transition-colors"
            >
              <Bot className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Ask Assistant</span>
            </button>
          )}
          {/* In-App Notifications */}
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              onClick={() => {
                setNotifOpen((prev) => !prev);
                setMenuOpen(false);
              }}
              aria-label="Notifications"
              aria-expanded={notifOpen}
              className="relative p-2 rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-blue-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl bg-white border border-slate-200 shadow-lg z-40 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    Notifications ({unreadCount} unread)
                  </span>
                  {unreadCount > 0 && onMarkAllNotificationsRead && (
                    <button
                      type="button"
                      onClick={() => onMarkAllNotificationsRead()}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-700"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      Mark all read
                    </button>
                  )}
                </div>

                <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                  {notifications.length === 0 ? (
                    <div className="p-5 text-center text-xs text-slate-400">
                      No notifications yet.
                    </div>
                  ) : (
                    notifications.slice(0, 12).map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          if (!n.is_read && onMarkNotificationRead) {
                            onMarkNotificationRead(n.id);
                          }
                          if (onOpenNotificationItem) {
                            onOpenNotificationItem(n);
                            setNotifOpen(false);
                          }
                        }}
                        className={`w-full text-left px-4 py-3 text-xs hover:bg-slate-50 transition-colors flex items-start gap-2.5 ${
                          !n.is_read ? 'bg-blue-50/40' : ''
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${
                            !n.is_read ? 'bg-blue-600' : 'bg-transparent'
                          }`}
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {n.priority && (
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-slate-100 text-slate-700">
                                {n.priority}
                              </span>
                            )}
                            {n.category && (
                              <span className="text-[10px] font-medium text-blue-700">{n.category}</span>
                            )}
                          </div>
                          <div className="font-semibold text-slate-900">{n.title}</div>
                          <div className="text-[11px] text-slate-600 leading-relaxed">{n.message}</div>
                          <div className="text-[10px] text-slate-400">
                            {n.display_created_at || formatShortDate(n.created_at)}
                          </div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
                <div className="px-4 py-2.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setNotifOpen(false);
                      if (onOpenNotificationsCenter) onOpenNotificationsCenter();
                    }}
                    className="text-[11px] font-semibold text-blue-600 hover:text-blue-700"
                  >
                    View All Notifications
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNotifOpen(false);
                      if (onOpenNotificationPreferences) onOpenNotificationPreferences();
                    }}
                    className="text-[11px] font-semibold text-slate-600 hover:text-slate-900"
                  >
                    Notification Preferences
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="relative" ref={dropdownRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            className="flex items-center gap-2.5 pl-2 pr-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/20"
          >
            <div className="w-7 h-7 rounded-lg bg-slate-900 text-white text-xs font-semibold flex items-center justify-center flex-shrink-0">
              {user.initials}
            </div>
            <div className="hidden sm:flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-slate-800 max-w-[140px] truncate">
                {user.displayName}
              </span>
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border whitespace-nowrap ${roleBadgeClass}`}
              >
                {roleLabel}
              </span>
            </div>
            <ChevronDown
              className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                menuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {menuOpen && (
            <div
              role="menu"
              className="absolute right-0 mt-2 w-64 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 z-40"
            >
              <div className="px-3.5 py-2.5 border-b border-slate-100">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-slate-900 text-white text-xs font-semibold flex items-center justify-center flex-shrink-0">
                    {user.initials}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      {user.displayName}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${roleBadgeClass}`}
                  >
                    <ShieldCheck className="w-3 h-3" />
                    {roleLabel}
                  </span>
                </div>
              </div>

              <div className="p-1">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onLogout();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Log out</span>
                </button>
              </div>
            </div>
          )}
          </div>
        </div>
      )}
    </header>
  );
}
