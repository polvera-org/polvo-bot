/** Built-in site strings per launch locale (FR-14). Owner content is never translated here. */
export type SiteLocale = "en" | "pt-BR";

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export interface SiteStrings {
  skipToContent: string;
  menu: string;
  mainNavigation: string;
  from: string;
  onRequest: string;
  closed: string;
  address: string;
  openingHours: string;
  phone: string;
  whatsapp: string;
  email: string;
  instagram: string;
  openInMaps: string;
  contact: string;
  viewLarger: string;
  close: string;
  previousImage: string;
  nextImage: string;
  imageOf: (index: number, total: number) => string;
  weekdays: Record<Weekday, string>;
}

export const SITE_STRINGS: Record<SiteLocale, SiteStrings> = {
  en: {
    skipToContent: "Skip to content",
    menu: "Menu",
    mainNavigation: "Main navigation",
    from: "From",
    onRequest: "On request",
    closed: "Closed",
    address: "Address",
    openingHours: "Opening hours",
    phone: "Phone",
    whatsapp: "WhatsApp",
    email: "Email",
    instagram: "Instagram",
    openInMaps: "Open in Maps",
    contact: "Contact",
    viewLarger: "View larger",
    close: "Close",
    previousImage: "Previous image",
    nextImage: "Next image",
    imageOf: (i, n) => `Image ${i} of ${n}`,
    weekdays: {
      mon: "Monday",
      tue: "Tuesday",
      wed: "Wednesday",
      thu: "Thursday",
      fri: "Friday",
      sat: "Saturday",
      sun: "Sunday",
    },
  },
  "pt-BR": {
    skipToContent: "Ir para o conteúdo",
    menu: "Menu",
    mainNavigation: "Navegação principal",
    from: "A partir de",
    onRequest: "Sob consulta",
    closed: "Fechado",
    address: "Endereço",
    openingHours: "Horário de funcionamento",
    phone: "Telefone",
    whatsapp: "WhatsApp",
    email: "E-mail",
    instagram: "Instagram",
    openInMaps: "Abrir no Maps",
    contact: "Contato",
    viewLarger: "Ampliar",
    close: "Fechar",
    previousImage: "Imagem anterior",
    nextImage: "Próxima imagem",
    imageOf: (i, n) => `Imagem ${i} de ${n}`,
    weekdays: {
      mon: "Segunda-feira",
      tue: "Terça-feira",
      wed: "Quarta-feira",
      thu: "Quinta-feira",
      fri: "Sexta-feira",
      sat: "Sábado",
      sun: "Domingo",
    },
  },
};

/** Display order of weekdays (Monday first). */
export const WEEKDAYS: ReadonlyArray<Weekday> = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
