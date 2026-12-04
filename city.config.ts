// Sve što je vezano uz grad. Za drugi grad promijeni ovo i pokreni `npm run gtfs:fetch`.
export const city = {
  name: 'Brčko',
  siteName: 'Brčko busom',
  /** Javna adresa stranice, za apsolutne poveznice (RSS). */
  siteUrl: 'https://brckobus.vercel.app',
  timeZone: 'Europe/Sarajevo',
  feedUrl: 'https://raw.githubusercontent.com/to0ony/gtfs-brcko-district/main/gtfs.zip',
  /** GTFS-RT obavijesti (protobuf); stranica ih čita u pregledniku, bez novog builda. */
  alertsUrl: 'https://raw.githubusercontent.com/to0ony/gtfs-brcko-district/main/alerts',
  sourceUrl: 'https://radiobrcko.ba/wp-content/uploads/2023/01/Gradski-prevoz-red-voznje.pdf',
  /**
   * Linije u Brčkom nemaju svoje boje: sve imaju isti crveni okvir s bijelim brojem, kao na tablama
   * na busevima (a plavi gornji rub je --sign u global.css). Bijeli tekst >= 4.5:1, a boja >= 3:1
   * prema podlozi u obje teme (tests/contrast.test.ts).
   */
  lineColor: '#D61F2C',
};
