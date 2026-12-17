import type { ReactNode } from 'react';
import { Text, Title } from '@mantine/core';

/** The band at the top of the projects and library pages: a title, a line about what is there,
 *  and the page's main actions (stacked under the text on a phone). */
export function PageHero({ eyebrow, title, subtitle, actions }: { eyebrow?: ReactNode; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <section className="hero">
      <div className="hero-text">
        {eyebrow && <Text className="hero-eyebrow">{eyebrow}</Text>}
        <Title order={1} className="hero-title">{title}</Title>
        {subtitle && <Text className="hero-sub">{subtitle}</Text>}
      </div>
      {actions && <div className="hero-actions">{actions}</div>}
    </section>
  );
}
