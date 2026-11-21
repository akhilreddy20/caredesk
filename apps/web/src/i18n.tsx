import { createContext, useContext, type PropsWithChildren } from "react";

export type UiLanguage = "en" | "hi";
const LanguageContext = createContext<UiLanguage>("en");

export function LanguageProvider({
  language,
  children,
}: PropsWithChildren<{ language: UiLanguage }>) {
  return (
    <LanguageContext.Provider value={language}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const language = useContext(LanguageContext);
  return {
    language,
    t: (english: string, hindi: string) =>
      language === "hi" ? hindi : english,
  };
}
