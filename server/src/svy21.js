// WGS84 to SVY21 (EPSG:3414), the same definition the frontend uses.
import proj4 from 'proj4'

proj4.defs('EPSG:3414', '+proj=tmerc +lat_0=1.366666666666667 +lon_0=103.8333333333333 +k=1 +x_0=28001.642 +y_0=38744.572 +ellps=WGS84 +units=m +no_defs')
const toSvy = proj4('EPSG:4326', 'EPSG:3414')

export const svy21 = (lat, lon) => toSvy.forward([lon, lat])
