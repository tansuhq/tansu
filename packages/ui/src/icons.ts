import {
  Banknote,
  Briefcase,
  Building,
  Calculator,
  Calendar,
  Car,
  ChartColumn,
  ChartLine,
  ChartPie,
  Circle,
  Coins,
  CreditCard,
  Download,
  FileText,
  Flame,
  Gauge,
  Globe,
  House,
  Landmark,
  Leaf,
  List,
  type LucideIcon,
  PiggyBank,
  Plug,
  Puzzle,
  Receipt,
  Scale,
  Settings,
  Shield,
  Table,
  Tag,
  Target,
  TrendingDown,
  TrendingUp,
  Upload,
  Users,
  Wallet,
} from "lucide-react";

/**
 * The icons a plugin's nav entry may name (`ui.nav[].icon`, docs/plugin-api.md).
 * A curated subset, so the sidebar keeps one visual language; names are
 * appended, never renamed or removed, because published manifests use them.
 */
export const ICONS = {
  banknote: Banknote,
  briefcase: Briefcase,
  building: Building,
  calculator: Calculator,
  calendar: Calendar,
  car: Car,
  "chart-column": ChartColumn,
  "chart-line": ChartLine,
  "chart-pie": ChartPie,
  coins: Coins,
  "credit-card": CreditCard,
  download: Download,
  "file-text": FileText,
  flame: Flame,
  gauge: Gauge,
  globe: Globe,
  home: House,
  landmark: Landmark,
  leaf: Leaf,
  list: List,
  "piggy-bank": PiggyBank,
  plug: Plug,
  puzzle: Puzzle,
  receipt: Receipt,
  scale: Scale,
  settings: Settings,
  shield: Shield,
  table: Table,
  tag: Tag,
  target: Target,
  "trending-down": TrendingDown,
  "trending-up": TrendingUp,
  upload: Upload,
  users: Users,
  wallet: Wallet,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;
export type Icon = LucideIcon;

export const ICON_NAMES: readonly IconName[] = Object.freeze(Object.keys(ICONS) as IconName[]);

/** True when `name` is in the curated set. */
export function isIconName(name: string): name is IconName {
  return Object.hasOwn(ICONS, name);
}

/** The icon for `name`; a plain circle for a name outside the set, so a bad manifest never breaks the sidebar. */
export function iconFor(name: string): Icon {
  return isIconName(name) ? ICONS[name] : Circle;
}
