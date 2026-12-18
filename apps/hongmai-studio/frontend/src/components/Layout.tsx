import React, { useCallback, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  Bell,
  Compass,
  EyeOff,
  FileSearch,
  Layers,
  LayoutDashboard,
  Menu,
  MessageSquareText,
  Radio,
  Settings,
  ShieldCheck,
  Tags,
  X,
} from "lucide-react";
import { AuroraBackground } from "@/components/AuroraBackground";
import { ForcePasswordResetModal } from "@/components/ForcePasswordResetModal";
import { AnnouncementBell } from "@/components/AnnouncementBell";
import { NotificationBell } from "@/components/NotificationBell";
import { OnboardingTour } from "@/components/OnboardingTour";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import { UserProfileMenu } from "@/components/UserProfileMenu";
import { useAuth } from "@/lib/auth";
import {
  hasSeenPageTour,
  markPageTourSeen,
  resolveTourKey,
} from "@/lib/onboardingSteps";
import { PERMS, SYSTEM_ANY_READ_PERMS, type PermCode } from "@/lib/permissions";

interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
  perm?: PermCode | PermCode[];
  section?: "main" | "admin";
}

const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "总览看板", icon: <LayoutDashboard className="w-4 h-4" />, section: "main" },
  {
    to: "/live",
    label: "直播间监控",
    icon: <Radio className="w-4 h-4" />,
    perm: PERMS.LIVE_READ,
    section: "main",
  },
  {
    to: "/feishu",
    label: "飞书通知组",
    icon: <Bell className="w-4 h-4" />,
    perm: PERMS.FEISHU_READ,
    section: "main",
  },
  {
    to: "/materials",
    label: "素材与包装台账",
    icon: <Layers className="w-4 h-4" />,
    perm: [PERMS.MATERIAL_READ, PERMS.ORDER_READ, PERMS.AUTOMATION_READ],
    section: "main",
  },
  {
    to: "/comments",
    label: "包装内容库",
    icon: <MessageSquareText className="w-4 h-4" />,
    perm: PERMS.COMMENT_READ,
    section: "main",
  },
  {
    to: "/visibility",
    label: "视频可见性管理",
    icon: <EyeOff className="w-4 h-4" />,
    perm: PERMS.VISIBILITY_READ,
    section: "main",
  },
  {
    to: "/admin/brands",
    label: "品牌与商品",
    icon: <Tags className="w-4 h-4" />,
    perm: PERMS.BRAND_READ,
    section: "admin",
  },
  {
    to: "/admin/users",
    label: "用户与权限",
    icon: <ShieldCheck className="w-4 h-4" />,
    perm: PERMS.RBAC_READ,
    section: "admin",
  },
  {
    to: "/admin/audit",
    label: "操作审计日志",
    icon: <FileSearch className="w-4 h-4" />,
    perm: PERMS.AUDIT_READ,
    section: "admin",
  },
  {
    to: "/admin/settings",
    label: "系统与配置",
    icon: <Settings className="w-4 h-4" />,
    perm: SYSTEM_ANY_READ_PERMS,
    section: "admin",
  },
];

export function Layout() {
  const { user, isPureViewer, can } = useAuth();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);

  const visibleMain = NAV_ITEMS.filter((n) => n.section === "main" && can(n.perm));
  const visibleAdmin = NAV_ITEMS.filter((n) => n.section === "admin" && can(n.perm));
  const mustResetPassword = Boolean(user?.must_change_password && !isPureViewer);

  const currentTourKey = resolveTourKey(location.pathname);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourRunId, setTourRunId] = useState(0);

  useEffect(() => {
    setTourOpen(false);
    if (!user?.id || !currentTourKey || mustResetPassword) return;
    if (hasSeenPageTour(user.id, currentTourKey)) return;

    const timer = window.setTimeout(() => {
      setTourRunId((n) => n + 1);
      setTourOpen(true);
    }, 380);
    return () => window.clearTimeout(timer);
  }, [user?.id, currentTourKey, mustResetPassword]);

  const handleCloseTour = useCallback(() => {
    if (user?.id && currentTourKey) {
      markPageTourSeen(user.id, currentTourKey);
    }
    setTourOpen(false);
  }, [user?.id, currentTourKey]);

  const handleStartTour = useCallback(() => {
    if (!currentTourKey) return;
    setTourRunId((n) => n + 1);
    setTourOpen(true);
  }, [currentTourKey]);

  const renderNavContent = (onNavigate?: () => void) => (
    <div className="flex flex-col h-full">
      {/* Brand Header */}
      <div className="px-5 py-5 border-b border-[var(--border-subtle)] flex items-center gap-3">
        <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[var(--accent-1)] to-[var(--accent-3)] flex items-center justify-center shadow-[0_0_20px_var(--glow-1)] shrink-0">
          <Activity className="w-5 h-5 text-[var(--text-on-accent)]" />
        </div>
        <div className="min-w-0">
          <div className="text-sm font-bold tracking-wide text-[var(--text-main)] truncate">
            红脉工坊
          </div>
          <div className="text-[10px] tracking-[1.8px] uppercase text-[var(--text-muted)]">
            HONGMAI STUDIO
          </div>
        </div>
      </div>

      {/* Nav Links */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        <div className="space-y-1">
          <div className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            业务中枢
          </div>
          {visibleMain.map((item) => {
            const active =
              item.to === "/" ? location.pathname === "/" : location.pathname.startsWith(item.to);
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={onNavigate}
                className={`relative flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  active
                    ? "text-[var(--text-main)] font-semibold"
                    : "text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-active"
                    transition={{ type: "spring", stiffness: 360, damping: 32 }}
                    className="absolute inset-0 rounded-xl bg-[var(--surface-hover)] border border-[var(--border-strong)] shadow-[0_0_16px_var(--glow-1)]"
                  />
                )}
                <span className="relative z-10 flex items-center gap-3">
                  <span className={active ? "text-[var(--accent-1)]" : ""}>{item.icon}</span>
                  <span>{item.label}</span>
                </span>
              </NavLink>
            );
          })}
        </div>

        {visibleAdmin.length > 0 && (
          <div className="space-y-1">
            <div className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              系统管理
            </div>
            {visibleAdmin.map((item) => {
              const active = location.pathname.startsWith(item.to);
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={onNavigate}
                  className={`relative flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                    active
                      ? "text-[var(--text-main)] font-semibold"
                      : "text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="sidebar-active"
                      transition={{ type: "spring", stiffness: 360, damping: 32 }}
                      className="absolute inset-0 rounded-xl bg-[var(--surface-hover)] border border-[var(--border-strong)] shadow-[0_0_16px_var(--glow-1)]"
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-3">
                    <span className={active ? "text-[var(--accent-1)]" : ""}>{item.icon}</span>
                    <span>{item.label}</span>
                  </span>
                </NavLink>
              );
            })}
          </div>
        )}
      </nav>

      {/* Theme Switcher */}
      <div className="p-4 border-t border-[var(--border-subtle)] bg-[var(--surface-alt)]">
        <ThemeSwitcher variant="sidebar" />
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col text-[var(--text-main)] relative">
      <AuroraBackground />

      {/* Unified Top Horizontal Nav */}
      <header className="sticky top-0 z-30 flex items-center gap-1 overflow-x-auto px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--sidebar-bg)]">
        {[...visibleMain, ...visibleAdmin].map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === "/"}
            className={({ isActive }) =>
              `flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors `
            }
          >
            {item.icon}
            <span>{item.label}</span>
          </NavLink>
        ))}
      </header>

      {/* Main Content */}
      <main className="flex-1 relative z-10 min-w-0">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          <Outlet />
        </div>
      </main>

      {mustResetPassword && <ForcePasswordResetModal />}
    </div>
  );
}