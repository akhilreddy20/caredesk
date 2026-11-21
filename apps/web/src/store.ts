import { configureStore } from "@reduxjs/toolkit";
import { setupListeners } from "@reduxjs/toolkit/query";
import { careDeskApi } from "./api";

export const store = configureStore({
  reducer: { [careDeskApi.reducerPath]: careDeskApi.reducer },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware().concat(careDeskApi.middleware),
});

setupListeners(store.dispatch);
export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
