import React from 'react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

const TABS = [
  { to: '/agent', labelKey: 'agent.tabs.queue', end: true },
  { to: '/agent/earnings', labelKey: 'agent.tabs.earnings' },
];

export default function AgentTabs() {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('agent.tabs.label')} className="flex gap-2 px-4 pt-4">
      {TABS.map(({ to, labelKey, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          className={({ isActive }) =>
            `flex-1 text-center text-sm min-h-[44px] flex items-center justify-center rounded-lg border transition-colors ${
              isActive
                ? 'border-primary-500 text-primary-500 font-semibold'
                : 'border-gray-200 dark:border-gray-800 text-gray-500'
            }`
          }
        >
          {t(labelKey)}
        </NavLink>
      ))}
    </nav>
  );
}
