# Credenciales locales

Usa los tokens, claves y credenciales reales solo en el equipo local. Nunca los incluyas en commits, ramas, etiquetas, pull requests, documentación, capturas ni archivos publicados en GitHub. Esto incluye las claves de Xiaomi, Bluetooth, OpenAI, TP-Link y Home Assistant.

Guarda las credenciales del panel en `.integration-credentials/` o en variables de entorno locales. Los archivos de ejemplo y las pruebas deben usar valores ficticios. Antes de actualizar `main`, revisa los archivos preparados para el commit y comprueba que las credenciales, los archivos de configuración real y los resultados del extractor queden fuera.

# Versiones de Upic

Cada publicación de cambios en `main` debe incrementar el número de `VERSION` respecto al `main` de GitHub. Por defecto, incrementa el último número, por ejemplo de `0.1.9` a `0.1.10`. Incluye el cambio de `VERSION` en la misma publicación y comprueba el número con `python panel.py --version`.
