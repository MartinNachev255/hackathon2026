The source of truth for a system for detection of critical health events. 

A platform that is installed locally per each organization. 

We will use Kubernetes mainly because of our plan to handle changing Cryptographic algorithms using zero-downtime deployment. Plus it offers a lot of built in benefits.

The goal of the system: Detect when people within the organization are experiencing critical health issues (fainting, heart attack, stroke, etc).

For now, these are the following detection systems: 

\- Cameras: do not do face recognition, but detect incidents: falls, seizures, unnatural body positions. 

\- Wristbands: sends pulse, detects falls with sensors (gyroscope, accelerometer), detects oxygen levels, sends location to bluetooth beacon. Every wristband is bound by ID to a person.

\- Bluetooth beacons: Placed strategically to allow for wristbands to send location signals, so people can be identified where they are. 

\- The cameras won’t know which person has fallen, but since the wristbands are personalized and connected to a specific patient the alerts they raise can include the name of the fallen patient

\- We will use React, because we are already familiar with it and it’s the most popular framework, which has the benefit of reusing 3rd party libraries and elements.

Movement of data: 

All sensing tools are connected to an internal network using WiFi. All data is sent to a single server, who ingests it and runs it through custom AI models when needed to give information regarding the situation of what is being sensed. If a critical situation is detected, alerts are sent through progressive system, where it first reaches a main dashboard. If signal is not marked.

An AI agent ingests the data from the fast and simple AI models and makes a decision regarding the response. If it decides to ignore, it does so. If it decides that a true emergency is happening, it has the needed tools to: Send a major alert to a centralized dashboard. If no response is given within 40 seconds, it escalates to calling either emergency phones or personal phones of the people in the shift. It engages in live conversation with the person, where it can make further decisions based on the response from the person on the phone.

Data and protection:  
We will keep anonymized incident data  
Wristbands will keep patient data mapped per id, will we keep a historical view?

Protection of beacons?  
Encryption of wristband data? How to change it without restarting the system? Excess bands to switch to the new algorithm, have a window where we work with both (Assume an MQTT broker over TLS, which has no end-to-end negotiation. Each message declares its own `alg`/`kid`, the server accepts several algorithms set by a runtime policy, and the policy reaches bands via a retained topic.) \- Looks correct, but policy message must be signed, and the broker must control who can publish it.   
Do we need to encrypt the data in the database? \- Yes, we plan on using zero-downtime deployment of the database and the service for this.  
Hotel? 

