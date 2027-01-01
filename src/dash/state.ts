// ダッシュボードの画面の状態と動き。中身は state/ のフォルダー（README「ダッシュボードの状態」）。使う側はここから読む。
export {
  type PanelResult, sure, listing, listError, listBusy, type ListTab, listTab, item, viewing, layout, editing, dirty, practice,
  values, results, openError, opening, problems, editorPanel, settingsOpen, shareOpen, lookOpen, lookTab, lookPanel, adding, sqlEdit, lastRun, asked,
  dataResults, selections, aoi, dataOpen, maximized, activeTab, splashOpen, dataView, period, records, sessionMarks, undoState,
  writing, locked, alone, templatesOpen, suggestOpen, bookmarksOpen, drills, backStack, readOnly, showOnly, canEdit, params, aoiNames,
  wantsShapeFor, panelById, versionOf, storedNow, refusedBy, syncHash, isShown,
} from "./state/core";
export { beginMove, endMove } from "./state/history";
export {
  dataStore, recentOnly, tryQuery, spanNote, timeColumnOf, periodConds, linkConds, dataColumns, isDateFor, dataKinds, dataValues, dataRange, tryLocal,
  tryHere, tryPanel,
} from "./state/answers";
export { needDays, readWhole, loadData, setAoi, moveAoi, historyBridge, setDataDefs, resolver } from "./state/load";
export { openedAt, schedule, reachLoaded, cloudsRead, skySteps, setSky, readWholePanel, recounts, tick } from "./state/run";
export { setValues, pick, setSelector, setPeriod } from "./state/values";
export { putLayout, takeDefs, undo, redo, arrangeNow } from "./state/swap";
export { runAll, runMissed, /** @public ブラウザのテストが使う（window.__analysis.dash） */ reloadIfChanged, /** @public 同じ */ beats } from "./state/refresh";
export {
  selectRows, selectTuples, selectRowsAs, selectKeys, selectExactly, excludeRows, setLink, setClock, setClockFrom, setClockBar, setCrossShow,
  clearSelection,
} from "./state/select";
export { sharePort, shareLink, bookmarkNow, addBookmark, removeBookmark, applyBookmark } from "./state/bookmarks";
export { loadList, refreshList, open, openSame, close, create, createPractice, createFrom, addDataTo, startEdit, cancelEdit, shown, listed } from "./state/open";
export {
  place, resize, resizePanel, setBoardSize, setPanelLook, clearPanelLook, copyPanelLook, setBoardLook, applyPreset, clearBoardLook, chooseLook,
  openLook, putPanel, setMap3d, removePanel, copyPanel, setLayoutProps, setItemProps,
} from "./state/panels";
export { blankPanel, blankTree, blankObs, blankObsMap, learnColumns, addSatellitePositions, addCalendar, calendarPresetLayer } from "./state/blanks";
export { versionNow, whenRefused, saveNow, saveMerged, rebase, unsures, keepUnsure, saveApart, duplicate, viewVersion, restoreVersion, takeAsked, shareNow, removeNow } from "./state/save";
export type { Unsure } from "./state/save";
export { showRecords, showOnMap } from "./state/records";
export { suggestionsFor, addSuggestions, openInSql, sqlWithData, takeFromSql, cancelSqlEdit, panelFromResult, addTo } from "./state/sqlview";
export {
  drillable, drillValue, drillDown, drillTo, openThrough, openOther, goBack, timeExtent, keepWebMap, setAdvanced, fired, alertLevels, setMetrics,
} from "./state/drill";
