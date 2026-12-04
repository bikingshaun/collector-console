export interface DArtist {
  id: number;
  name: string;
  anv?: string;
  join?: string;
}

export interface DLabel {
  id: number;
  name: string;
  catno: string;
}

export interface DFormat {
  name: string;
  qty: string;
  text?: string;
  descriptions?: string[];
}

export interface BasicInformation {
  id: number;
  master_id: number | null;
  title: string;
  year: number;
  thumb: string;
  cover_image: string;
  artists: DArtist[];
  labels: DLabel[];
  formats: DFormat[];
  genres?: string[];
  styles?: string[];
}

export interface CollectionRelease {
  id: number;
  instance_id: number;
  folder_id: number;
  date_added: string;
  rating: number;
  basic_information: BasicInformation;
  notes?: { field_id: number; value: string }[];
}

export interface Want {
  id: number;
  date_added: string;
  rating: number;
  notes?: string;
  basic_information: BasicInformation;
}

/** Subset of GET /releases/{id} used for pressing details. */
export interface ReleaseDetail {
  id: number;
  country?: string;
  released?: string;
  notes?: string;
  identifiers?: { type: string; value: string; description?: string }[];
  tracklist?: { position: string; title: string; duration: string; type_: string }[];
  images?: { type: string; uri: string; width: number; height: number }[];
}
