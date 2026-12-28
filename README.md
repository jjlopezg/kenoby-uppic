# kenoby&uppic

Panel táctil de 800 × 480 para la Raspberry Pi del taller.

## Probarlo en el ordenador

Requiere Python 3.10 o posterior. En Visual Studio con la carga de trabajo de Python, abre `kenoby-uppic.pyproj` y ejecuta con Ctrl+F5. Desde una terminal, sitúate en esta carpeta y ejecuta:

```sh
python panel.py --demo --open-browser
```

El panel empieza en http://127.0.0.1:8765. Para comprobar la pantalla de 7 pulgadas, fija 800 × 480 en la vista adaptable de las herramientas del navegador. La demo simula sensores, luces, enchufes, redes Wi-Fi y el apagado.

## Personalizar la pantalla

En **Inicio → Ajustes** o con **+**, crea, renombra o borra espacios y marca las tarjetas de cada uno. El navegador conserva estos ajustes. La cuadrícula se adapta hasta ocho tarjetas por página a 800 × 480. Los puntos y el gesto horizontal cambian de página.

## Conectar la Raspberry Pi y los dispositivos

Copia `config.example.json` a `config.json` y adapta `devices`, `sensors` y los ejecutables de `apps`. Arranca el panel sin `--demo`. Si quieres permitir **Inicio → Apagar**, arranca en Linux con `--allow-shutdown` desde una sesión local autorizada por el sistema.

- **Yeelight por LAN.** Activa Control LAN en un modelo compatible, instala `yeelight` en el entorno de Python y configura `"driver": "yeelight"` y `"host": "IP_DEL_DISPOSITIVO"` en su entrada.
- **Xiaomi MIoT.** Instala `python-miio` y configura `"driver": "miot"`, `host`, `siid`, `piid` y `token_env`. Selecciona la propiedad de encendido del modelo. `token_env` es el nombre de la variable de entorno que contiene el token del aparato.
- **Cámaras Xiaomi.** Comprueba la referencia en la lista de [modelos compatibles de go2rtc](https://github.com/AlexxIT/go2rtc/blob/master/internal/xiaomi/DEVICES.md). Configura la cámara en go2rtc siguiendo su [documentación](https://github.com/AlexxIT/go2rtc/blob/master/internal/xiaomi/README.md). En **Ajustes → Cámaras Xiaomi**, guarda el nombre, el modelo y la URL HTTP del visor, por ejemplo `http://127.0.0.1:1984/stream.html?src=entrada` si go2rtc se ejecuta en la misma Pi. El panel carga el visor al tocar la tarjeta y deja de cargarlo al cerrarla. Introduce las credenciales de Xiaomi en go2rtc.
- **Wi-Fi.** **Ajustes → Wi-Fi** muestra las redes que devuelve NetworkManager. **Gestionar Wi-Fi** abre el editor del escritorio. El comando predeterminado es `nm-connection-editor` y se puede ajustar en `apps.wifi`.
