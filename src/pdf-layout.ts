import { SUMMARY_LIMITS } from "./text";

export type PdfColor = [number, number, number];

export interface PdfLayout {
  page: {
    width: number;
    height: number;
    margin: number;
    top: number;
    footerReserve: number;
    footerY: number;
  };
  typography: {
    title: number;
    subtitle: number;
    metadata: number;
    body: number;
    eventTitle: number;
    summary: number;
    source: number;
    link: number;
    footer: number;
    regionTitle: number;
  };
  lineGap: {
    body: number;
    eventTitle: number;
    summary: number;
  };
  spacing: {
    titleAfter: number;
    statsBeforeRule: number;
    regionTitleAfter: number;
    eventAfter: number;
    emptyRegionAfter: number;
    regionAfter: number;
    ruleAfter: number;
    ruleThickness: number;
  };
  indent: {
    eventTitle: number;
    eventDetails: number;
    emptyRegion: number;
  };
  summaryMaxLines: number;
  colors: {
    body: PdfColor;
    subtitle: PdfColor;
    metadata: PdfColor;
    muted: PdfColor;
    link: PdfColor;
    footer: PdfColor;
    empty: PdfColor;
    copyright: PdfColor;
    rule: PdfColor;
    strongRule: PdfColor;
    warning: PdfColor;
  };
}

/** Default one-page-flow report; edit this object to restyle the PDF. */
export const DEFAULT_PDF_LAYOUT: PdfLayout = {
  page: {
    width: 595.28,
    height: 841.89,
    margin: 54,
    top: 56,
    footerReserve: 40,
    footerY: 26,
  },
  typography: {
    title: 20,
    subtitle: 12,
    metadata: 9,
    body: 10,
    eventTitle: 11,
    summary: 9,
    source: 9,
    link: 8,
    footer: 8,
    regionTitle: 14,
  },
  lineGap: {
    body: 1.55,
    eventTitle: 1.45,
    summary: 1.45,
  },
  spacing: {
    titleAfter: 2,
    statsBeforeRule: 6,
    regionTitleAfter: 2,
    eventAfter: 7,
    emptyRegionAfter: 6,
    regionAfter: 4,
    ruleAfter: 14,
    ruleThickness: 0.7,
  },
  indent: {
    eventTitle: 4,
    eventDetails: 18,
    emptyRegion: 12,
  },
  summaryMaxLines: SUMMARY_LIMITS.pdfLines,
  colors: {
    body: [0.1, 0.1, 0.1],
    subtitle: [0.25, 0.25, 0.25],
    metadata: [0.3, 0.3, 0.3],
    muted: [0.35, 0.35, 0.35],
    link: [0.2, 0.3, 0.6],
    footer: [0.45, 0.45, 0.45],
    empty: [0.4, 0.4, 0.4],
    copyright: [0.4, 0.4, 0.4],
    rule: [0.75, 0.75, 0.75],
    strongRule: [0.35, 0.35, 0.35],
    warning: [0.7, 0.1, 0.1],
  },
};
