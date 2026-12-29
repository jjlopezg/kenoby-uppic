# kenoby&uppic

Panel táctil de 800 × 480 para la Raspberry Pi del taller.

## Probarlo en el ordenador

Requiere Python 3.10 o posterior. En Visual Studio con la carga de trabajo de Python, abre `kenoby-uppic.pyproj` y ejecuta con Ctrl+F5. Desde una terminal, sitúate en esta carpeta y ejecuta:

```sh
python panel.py --demo --open-browser
```

El panel empieza en http://127.0.0.1:8765. Para comprobar la pantalla de 7 pulgadas, fija 800 × 480 en la vista adaptable de las herramientas del navegador. La demo simula sensores, luces, enchufes, redes Wi-Fi y el apagado.

En **Ajustes → Dispositivos → Añadir dispositivo** puedes buscar una luz simulada, probar su conexión y añadirla a un espacio. Los dispositivos y conexiones de la demo se guardan por separado en `.demo-integrations.json`. Los indicadores superiores abren **Wi-Fi y red** al tocarlos. En la Raspberry Pi muestran el estado de Wi-Fi y Ethernet según NetworkManager.

## Personalizar la pantalla

En **Inicio → Ajustes** o con **+**, crea, renombra o borra espacios y marca las tarjetas de cada uno. El navegador conserva estos ajustes. La cuadrícula se adapta hasta ocho tarjetas por página a 800 × 480. Los puntos y el gesto horizontal cambian de página.

En **Ajustes → Sensores**, añade, cambia o quita lecturas de la cabecera. Puedes elegir otro sensor, un nombre visible y un icono. Cada sensor físico se define en `config.json`. Usa un `id` único y estable para conservar la selección aunque cambie el nombre del sensor.

## Multimedia

Pulsa **Multimedia** junto a los espacios. En **Ajustes → Espacios y tarjetas** puedes añadir una tarjeta para cada fuente. También puedes crear accesos rápidos desde Inicio. Los accesos anteriores de YouTube y Spotify abren ahora su sección del panel.

- **Radio online** permite escuchar Rock FM, LOS40 Classic, KISS FM y Cadena 100 con un toque. Pulsa **Guardar** para añadir la emisora a tus favoritos. También puedes introducir el enlace directo de otra emisión en un formato compatible con el navegador, por ejemplo MP3.
- **Spotify** admite enlaces de `open.spotify.com` a listas, álbumes, artistas, canciones, episodios y programas. El reproductor oficial puede limitarse a una previsualización. Usa **Abrir en la web** para acceder al servicio completo.
- **YouTube** admite vídeos y listas de reproducción. Si el propietario impide la reproducción integrada, usa **Abrir en la web**. El vídeo se cierra al salir.
- **Amazon Music** abre una ventana independiente de Chromium, Chrome o Edge. Deja el enlace vacío para entrar en `music.amazon.es` o pega un enlace de ese dominio. Si no tienes teclado, desmarca **Pantalla completa** antes de abrir la ventana. Inicia sesión en Amazon. Si el panel no encuentra el navegador, indica su ejecutable en `apps.browser` o utiliza el enlace web.
- **Local y USB** abre el selector de archivos del navegador. Selecciona uno o varios audios de una unidad montada. El panel reproduce la cola en orden y permite cambiar de pista. Los archivos permanecen en el equipo y hay que seleccionarlos de nuevo al recargar la página.

Pulsa **Guardar** para añadir un enlace a **Favoritos**. Puedes darle un nombre o guardar de nuevo el mismo enlace para renombrarlo. El navegador guarda los enlaces en este perfil. Evita guardar direcciones con claves o tokens privados.

**Volver al panel** mantiene la radio y la cola local mientras cambias de espacio. Toca de nuevo **Multimedia** para recuperar los controles. **Parar** detiene el audio. El icono de altavoz controla la salida predeterminada en Linux si hay una sesión activa de PipeWire con WirePlumber y `wpctl`. En la demo o sin ese mezclador solo controla la radio y la cola local.

### Probar Multimedia

Desde la raíz del proyecto, ejecuta las pruebas de Python. La prueba táctil adicional requiere Node.js 20 o posterior, el paquete `playwright` y Chrome. Admite `BROWSER_CHANNEL=msedge` y la variable `PYTHON` para indicar otro ejecutable de Python.

```sh
python -m unittest discover -s tests -v
node --test tests/multimedia.test.cjs
```

La prueba táctil arranca un servidor de demo en un puerto libre, reproduce WAV silenciosos e intercepta las solicitudes a proveedores externos. La reproducción protegida y el volumen de la Pi requieren una comprobación en el equipo físico.

## Conectar la Raspberry Pi y los dispositivos

Copia `config.example.json` a `config.json` y adapta `devices`, `sensors` y los ejecutables de `apps`. Arranca el panel sin `--demo`. Si quieres permitir **Inicio → Apagar**, arranca en Linux con `--allow-shutdown` desde una sesión local autorizada por el sistema.

- **Yeelight por LAN.** Activa Control LAN en un modelo compatible e instala `yeelight` en el entorno de Python. Desde **Ajustes → Dispositivos**, busca la luz o introduce su IPv4 local y prueba la conexión. El panel guarda la entrada en `config.json`. También puedes configurar manualmente `"driver": "yeelight"` y `"host": "IP_DEL_DISPOSITIVO"`. Si copias el ejemplo, asigna la IP a la entrada `luz-salon` o retira esa entrada de muestra.

- **Xiaomi MIoT.** En **Ajustes → Dispositivos → Añadir dispositivo → Buscar en la red**, selecciona el equipo Xiaomi miIO encontrado o introduce su IP en el alta manual. La búsqueda muestra la IP. Para **Consultar modelo**, instala `python-miio` e introduce el token del dispositivo. Después elige el tipo de tarjeta e indica el SIID y el PIID de la propiedad de encendido en **Configuración avanzada**. Los tokens se guardan en `.integration-credentials` junto a `config.json`, con permisos restrictivos en Linux. Incluye ese directorio en tus copias de seguridad privadas. Las configuraciones existentes con `token_env` siguen funcionando.
- **Cámaras Xiaomi.** Comprueba la referencia en la lista de [modelos compatibles de go2rtc](https://github.com/AlexxIT/go2rtc/blob/master/internal/xiaomi/DEVICES.md). Configura la cámara en go2rtc siguiendo su [documentación](https://github.com/AlexxIT/go2rtc/blob/master/internal/xiaomi/README.md). En **Ajustes → Cámaras Xiaomi**, guarda el nombre, el modelo y la URL HTTP del visor, por ejemplo `http://127.0.0.1:1984/stream.html?src=entrada` si go2rtc se ejecuta en la misma Pi. El panel carga el visor al tocar la tarjeta y deja de cargarlo al cerrarla. Introduce las credenciales de Xiaomi en go2rtc.
- **Wi-Fi.** **Ajustes → Wi-Fi** muestra las redes que devuelve NetworkManager. **Gestionar Wi-Fi** abre el editor del escritorio. El comando predeterminado es `nm-connection-editor` y se puede ajustar en `apps.wifi`.

Los controladores de integración se registran en `integrations/__init__.py`. Cada módulo describe el tipo de tarjeta y los campos de alta, valida los datos y expone la operación `power(config, on=None)`. El panel mantiene la simulación y el catálogo de tarjetas.

**Ajustes → Dispositivos → Añadir dispositivo → Buscar en la red** ejecuta el descubrimiento de los plugins compatibles. Selecciona un resultado, prueba su conexión y elige el espacio antes de guardar. El método opcional `discover(demo)` de cada plugin devuelve resultados con dirección, nombre y modelo. Al editar un dispositivo se conserva su identificador y la tarjeta permanece en los espacios guardados.

**Ajustes → Información de la Pi** muestra el modelo, el sistema, la arquitectura, la temperatura, el tiempo encendida, la RAM y el almacenamiento. En la demo estos datos se simulan.

### Tapo y Matter

- **Tapo directo.** Instala `python-kasa` en el entorno de Python del panel. Guarda la cuenta TP-Link una vez en **Ajustes → Integraciones**, o introdúcela al dar de alta un equipo. Tras buscar y seleccionar una luz o un enchufe Tapo en **Dispositivos**, elige la conexión guardada. La compatibilidad depende del modelo y del firmware.
- **Matter sin cuenta TP-Link.** Empareja el equipo con la [integración Matter de Home Assistant](https://www.home-assistant.io/integrations/matter/) con su código QR o numérico. Guarda la URL y un [token de acceso de Home Assistant](https://developers.home-assistant.io/docs/api/rest/) en **Ajustes → Integraciones**. En **Dispositivos**, elige Matter en el alta manual, selecciona esa conexión, pulsa **Buscar en Home Assistant** y selecciona la entidad. La misma conexión sirve para varias luces y enchufes.
