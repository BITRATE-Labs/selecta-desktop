import js from "@eslint/js";
import ts from "typescript-eslint";
import hooks from "eslint-plugin-react-hooks";
export default ts.config(js.configs.recommended, ...ts.configs.recommended, {
  files: ["src/**/*.tsx", "src/**/*.ts"],
  plugins: { "react-hooks": hooks },
  rules: {
    ...hooks.configs.recommended.rules,
    // Native tooltips look like Windows, not Selecta. Use data-hint.
    "no-restricted-syntax": [
      "error",
      {
        selector:
          "JSXOpeningElement[name.name=/^[a-z]/] > JSXAttribute[name.name='title']",
        message: "No native tooltips: use data-hint or aria-label.",
      },
    ],
  },
});
