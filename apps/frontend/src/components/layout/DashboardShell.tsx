/**
 * DashboardShell — L3 layout component for admin/tenant routes.
 */
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ScanBarcode } from 'lucide-react';
import { DashboardHeader } from '@/components/business/dashboard/DashboardHeader';
import { DashboardFooter } from '@/components/business/dashboard/DashboardFooter';
import type { NavItem } from '@/components/business/dashboard/DashboardHeader';

export interface DashboardShellProps {
  navItems?: NavItem[];
  children: ReactNode;
  className?: string;
}

export function DashboardShell({ navItems = [], children, className }: DashboardShellProps) {
  const { pathname } = useLocation();
  const { t } = useTranslation('scanner');
  const hideFab = pathname === '/app/dashboard/scanner' || pathname.startsWith('/admin');
  return (
    <div className={`flex flex-col ${className ?? ''}`} style={{ minHeight: '100dvh' }}>
      <DashboardHeader navItems={navItems} />
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      <DashboardFooter />
      {!hideFab && (
        <Link
          to="/app/dashboard/scanner"
          aria-label={t('fabLabel')}
          data-testid="scanner-fab"
          className="fixed bottom-[calc(env(safe-area-inset-bottom)+16px)] left-1/2 z-40 flex h-14 w-14 -translate-x-1/2 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-transform hover:scale-105 active:scale-95 lg:hidden"
        >
          <ScanBarcode size={26} aria-hidden />
        </Link>
      )}
    </div>
  );
}
