import {createOfferSchema, createUserSchema} from '../shared/middleware/schemas.js';
import {Facility, HousingType, Offer} from '../types/offer.type.js';
import {UserType} from '../types/user.type.js';

const LIST_SEPARATOR = ';';
const EXPECTED_FIELD_COUNT = 23;

export function createOffer(line: string): Offer {
  const fields = line.split('\t');

  if (fields.length !== EXPECTED_FIELD_COUNT) {
    throw new Error(`Ожидалось полей: ${EXPECTED_FIELD_COUNT}, получено: ${fields.length}`);
  }

  const [
    title,
    description,
    postDate,
    cityName,
    cityLatitude,
    cityLongitude,
    previewImage,
    images,
    isPremium,
    isFavorite,
    rating,
    housingType,
    rooms,
    guests,
    price,
    facilities,
    authorName,
    authorEmail,
    authorAvatar,
    authorPassword,
    authorType,
    latitude,
    longitude
  ] = fields;

  if (![isPremium, isFavorite].every((value) => value === 'true' || value === 'false')) {
    throw new Error('Флаги isPremium и isFavorite должны быть true или false');
  }
  if ([cityLatitude, cityLongitude, rating, rooms, guests, price, latitude, longitude].some((value) => value.trim() === '')) {
    throw new Error('Числовые поля не должны быть пустыми');
  }

  const offer: Offer = {
    title,
    description,
    postDate: new Date(postDate),
    city: {
      name: cityName,
      location: {
        latitude: Number(cityLatitude),
        longitude: Number(cityLongitude)
      }
    },
    previewImage,
    images: images.split(LIST_SEPARATOR),
    isPremium: isPremium === 'true',
    isFavorite: isFavorite === 'true',
    rating: Number(rating),
    type: housingType as HousingType,
    rooms: Number(rooms),
    guests: Number(guests),
    price: Number(price),
    facilities: facilities.split(LIST_SEPARATOR) as Facility[],
    author: {
      name: authorName,
      email: authorEmail,
      avatarPath: authorAvatar || undefined,
      password: authorPassword,
      type: authorType as UserType
    },
    commentsCount: 0,
    location: {
      latitude: Number(latitude),
      longitude: Number(longitude)
    }
  };

  const {author, isFavorite: favorite, commentsCount, ...data} = offer;
  void favorite;
  void commentsCount;
  const {avatarPath, ...userData} = author;
  const offerResult = createOfferSchema.validate({...data, postDate}, {abortEarly: false, convert: false});
  const userResult = createUserSchema.validate(userData, {abortEarly: false, convert: false});
  const errors = [offerResult.error, userResult.error].filter(Boolean);
  if (errors.length > 0) {
    throw new Error(errors.map((error) => error?.message).join('; '));
  }

  return {
    ...offer,
    ...offerResult.value,
    postDate: new Date(offerResult.value.postDate),
    author: {...userResult.value, avatarPath}
  };
}
