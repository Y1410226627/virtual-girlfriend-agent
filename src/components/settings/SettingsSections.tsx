'use client';
import { LocalText } from '@/components/Locale';

import { useEffect } from 'react';

const sections = [
  ['models', '模型与接口'],
  ['companion', '陪伴偏好'],
  ['device', '外观与声音'],
  ['data', '资料与隐私'],
] as const;
export type SettingsSection = typeof sections[number][0];

export function SettingsSections({ section, onChange }: {
  section: SettingsSection;
  onChange: (next: SettingsSection) => void;
}) {
  useEffect(() => {
    const sync = () => onChange(sections.find(([id]) => '#' + id === location.hash)?.[0] || 'models');
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [onChange]);

  return (
    <nav aria-label="设置分类" className="settings-sections mb-5 grid grid-cols-2 gap-1 rounded-2xl border line surf p-1 sm:grid-cols-4">
      {sections.map(([id, label]) => (
        <a key={id} href={'#' + id} aria-current={section === id ? 'page' : undefined}
          className={'rounded-xl px-1 py-3 text-center text-sm ' + (section === id ? 'accent-soft acc font-semibold' : 'ink-2')}>
          <LocalText value={label} />
        </a>
      ))}
    </nav>
  );
}
