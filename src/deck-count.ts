import { createContext, useContext } from "react";
import { defaultSides } from "./api";

export const VisibleSides = createContext(defaultSides);
export const useVisibleSides = () => useContext(VisibleSides);
