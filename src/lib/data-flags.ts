/**
 * dataImport y dataExport son hijas de sheetsEnabled: si el servidor no las envía (versión anterior)
 * heredan su valor; y sin sheetsEnabled nunca están activas.
 */
export function inheritDataFlags(feat: { sheetsEnabled?: boolean; dataImport?: boolean; dataExport?: boolean; dataWhatsapp?: boolean }): { dataImport: boolean; dataExport: boolean; dataWhatsapp: boolean } {
  const parent = feat.sheetsEnabled === true
  return {
    dataImport: parent && (feat.dataImport ?? parent),
    dataExport: parent && (feat.dataExport ?? parent),
    dataWhatsapp: parent && (feat.dataWhatsapp ?? parent),
  }
}

